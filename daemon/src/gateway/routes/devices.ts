import type {
  ContinuityRequest,
  DeviceStopAnswer,
  DeviceWorkAnswer,
  DropApprovalRequest,
  EnrolAnswer,
  EnrolRequest,
  Operation,
  PushRequest,
  RevokeRequest,
  SecretRequest,
  UnfollowRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { INCOMING_KEY } from '../../installation/incoming.ts';
import { noteSignIn } from '../../installation/payer.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { onlyOn } from '../../vault/unseen.ts';
import type { Tx } from '../../store/index.ts';
import { keepSecret } from '../continuity.ts';
import { workOf } from '../device-work.ts';
import { type Device, runsOf } from '../devices.ts';
import { isHeld, requireTheirs, sayFirst } from '../held.ts';
import { type CheckedOffer, Offers } from '../offers.ts';
import { linkKeyIn } from '../pairing.ts';
import type { Parts } from '../parts.ts';
import { isPushKey } from '../push/seal.ts';
import { ASIDE, connectionOf } from '../under-question.ts';

/** Devices and their keys, push addresses, and secrets on their way to the helper. */
export function mountDevices(p: Parts): void {
  const h = p.host;
  const { devices, offered, offers, ownerSigned } = p;

  const undo = (c: CheckedOffer): void => {
    offered.undo(c);
    offers.undo(c);
    devices.sendHostCalls();
  };

  const known = (t: Tx, deviceId: string): Device => {
    const d = devices.find(t, deviceId);
    if (d === null) throw new XinuError('not_found', 'no such device');
    return d;
  };

  // Rule 28. The signature itself is spent in the transaction of the operation.
  mount<RouteInput<EnrolRequest>, EnrolAnswer>('POST /devices/enrol', {
    async prepare({ body }, c) {
      const host = await p.owners.port('pairingHost');
      const checked = h().store.tx((t) => {
        const signed = ownerSigned.verify(t, body.owner, ['device'], c.deviceId);
        const found = offers.check(t, Offers.fromBody(signed, body.proof));
        if (host === null) {
          throw new XinuError('unsupported', 'nothing can pair until Xinu Host is there');
        }
        offers.spend(t, found.offer);
        return found;
      });
      try {
        // First: Xinu Host remembers what it stored and had to undo as revoked, and the same Mac shows a new code.
        if (!checked.knowsTheWay) await offered.reach(checked, body.owner);
        await offers.atHost(checked, body.owner, offered.leftFor(checked));
      } catch (e) {
        undo(checked);
        throw e;
      }
      return checked;
    },
    undo(prepared) {
      undo(prepared as CheckedOffer);
    },
    handle(t, { body }, c, prepared) {
      const checked = prepared as CheckedOffer;
      const { offer, deviceId, signKeyId, approveKeyId: keyId, existed } = checked;
      const there = devices.bySignKey(t, signKeyId);
      // The helper took its time: the device can have been revoked, or enrolled by another offer.
      if (existed ? there?.id !== deviceId || there.revoked : there !== null && !there.revoked) {
        throw new XinuError('conflict', 'the device changed meanwhile. Show a new offer');
      }
      const now = h().clock.now();
      const device = {
        ...{ id: deviceId, name: offer.name, kind: offer.kind, signPub: offer.signPub, signKeyId },
        ...{ hostInstalled: offer.hostInstalled, hostTag: body.hostTag, letInBy: c.deviceId },
        ...linkKeyIn(offer),
      };
      devices.enrol(t, device, now);
      if (keyId !== undefined && offer.approvePub !== undefined) {
        const key = { deviceId, keyId, pub: offer.approvePub, state: 'pending' as const };
        const signed = { owner: JSON.stringify(body.owner), offer: JSON.stringify(offer) };
        devices.addApprovalKey(t, { ...key, ...signed }, now);
      }
      devices.tellEnrolled(t, deviceId, { by: c.deviceId, signedBy: body.owner.keyId, isNew: !existed });
      offers.done(t, checked);
      offered.letIn(checked);
      return { status: 201, response: { deviceId } };
    },
    after: () => devices.watchLate(),
  });

  /** What a removed device had a part in and is not over. Says how many runs that were. */
  const stopWorkOf = (t: Tx, id: string, by: string): number =>
    h()
      .port('engine')
      .stopRunsOf(t, { devices: [id], runs: runsOf(t, [id]), by });

  type Revoked = { deviceId: string; stopped?: number; unanswered?: { id: string; name: string }[] };
  mount<RouteInput<RevokeRequest>, Revoked>('POST /devices/{id}/revoke', {
    handle(t, { params, body }, c) {
      const deviceId = params['id'] ?? '';
      p.newcomers.mayEnd(t, c, deviceId);
      p.newcomers.beforeItGoes(t, deviceId, c, body.about ?? []);
      // With the trust or not at all: whoever asked may be gone before a second request. And before the trust goes, as its
      // private work ends with that, and would not be counted here.
      const stopped = body.stop === true ? { stopped: stopWorkOf(t, deviceId, c.deviceId) } : {};
      devices.revokeIn(t, deviceId, c.deviceId);
      if (body.lost === true) t.prepare('UPDATE devices SET lost = 1 WHERE id = ?').run([deviceId]);
      const unanswered = p.newcomers.unanswered(t);
      return {
        status: 200,
        response: { deviceId, ...stopped, ...(unanswered.length === 0 ? {} : { unanswered }) },
      };
    },
  });

  mount<RouteInput, DeviceWorkAnswer>('GET /devices/{id}/work', {
    handle(t, { params }, c) {
      const { id } = known(t, params['id'] ?? '');
      // The number is for whoever may take the device away: one of the owner's in an app, or the device itself.
      const isTold = c.kind !== 'cli' && (id === c.deviceId || !isHeld(t, c.deviceId));
      return {
        status: 200,
        response: { work: workOf(t, id, c.deviceId), ...(isTold ? { vault: onlyOn(t, id) } : {}) },
      };
    },
  });

  // Of one that is there still, the owner stops what they want in the talk itself.
  mount<RouteInput<Operation>, DeviceStopAnswer>('POST /devices/{id}/stop', {
    handle(t, { params }, c) {
      const { id, revoked } = known(t, params['id'] ?? '');
      p.newcomers.mayEnd(t, c, id);
      if (!revoked) throw new XinuError('conflict', 'remove the device first');
      return { status: 200, response: { stopped: stopWorkOf(t, id, c.deviceId) } };
    },
  });

  mount<RouteInput<DropApprovalRequest>, { deviceId: string }>('POST /devices/{id}/drop-approval', {
    handle(t, { params, body }, c) {
      const deviceId = params['id'] ?? '';
      const { keyId, hostInstalled } = body;
      p.newcomers.mayEnd(t, c, deviceId);
      devices.dropIn(t, {
        ...{ deviceId, keyId, by: c.deviceId },
        ...(hostInstalled === true ? { hostInstalled } : {}),
      });
      return { status: 200, response: { deviceId } };
    },
  });

  mount<RouteInput<ContinuityRequest>, object>('POST /devices/continuity', {
    handle(t, { body }, c) {
      keepSecret(t, c.deviceId, body.secret);
      return { status: 200, response: {} };
    },
  });

  mount<RouteInput<PushRequest>, object>('POST /push/register', {
    handle(t, { body }, c) {
      const { kind, token, environment, topic, pushKey, runId = null, buildExpiresAt } = body;
      if (!isPushKey(pushKey))
        throw new XinuError('invalid_argument', 'the push key of the app is no P-256 point');
      // One without a run would never end.
      if (kind === 'live_activity' && runId === null)
        throw new XinuError('invalid_argument', 'an activity follows one run');
      // Behind another address the app may be a new one, which holds nothing of what the old one had set by itself.
      const isSame =
        t
          .prepare('SELECT 1 AS n FROM push_tokens WHERE device_id = ? AND token = ? AND push_key = ?')
          .get([c.deviceId, token, pushKey]) !== undefined;
      if (kind === 'alert' && !isSame) h().optional('heldFirings')?.distrust(t, c.deviceId);
      // The new address of an app takes the place of its old one.
      t.prepare('DELETE FROM push_tokens WHERE device_id = ? AND kind = ? AND topic = ? AND run_id IS ?').run(
        [...[c.deviceId, kind, topic, runId]],
      );
      t.prepare(
        `INSERT INTO push_tokens (device_id, kind, token, environment, topic, push_key, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (token) DO UPDATE SET device_id = excluded.device_id,
           kind = excluded.kind, environment = excluded.environment, topic = excluded.topic,
           push_key = excluded.push_key, run_id = excluded.run_id, created_at = excluded.created_at`,
      ).run([c.deviceId, kind, token, environment, topic, pushKey, runId, h().clock.now()]);
      if (buildExpiresAt !== undefined) {
        t.prepare('UPDATE devices SET build_expires_at = ? WHERE id = ?').run([buildExpiresAt, c.deviceId]);
      }
      return { status: 200, response: {} };
    },
    after: () => h().optional('pushStatus')?.look(),
  });

  // "Stop following". Nothing of it stays here, whether or not Apple can be reached.
  mount<RouteInput<UnfollowRequest>, object>('POST /push/unfollow', {
    handle(t, { body }, c) {
      t.prepare("DELETE FROM push_tokens WHERE device_id = ? AND kind = 'live_activity' AND token = ?").run([
        c.deviceId,
        body.token,
      ]);
      return { status: 200, response: {} };
    },
  });

  mount<RouteInput<SecretRequest>, object>('POST /secrets/{name}', {
    async prepare({ params, body }, c) {
      const { entry, value } = body;
      const name = params['name'] ?? '';
      // The key of a provider is one text. As a bundle it would take the place of one that works, and work for nobody.
      if (entry !== undefined && name.startsWith('provider.'))
        throw new XinuError('invalid_argument', 'the key of a provider has no entries');
      // Of a person who has no window at Xinu Host. A key that opens nothing must not take the place of one that does.
      if (name === 'backup.key') await h().optional('installation')?.checkKey(value);
      if (name === INCOMING_KEY) await h().port('restoreParts').checkKey(value);
      const account = connectionOf(name);
      const connections = account === null ? null : await p.owners.port('connections');
      const carrier = await p.owners.port('secretCarrier');
      if (connections === null && carrier === null)
        throw new XinuError('unsupported', 'nothing keeps secrets until Xinu Host is there');
      // One that waits aside takes the place of none.
      const isAside = h().store.readTx((r) => isHeld(r, c.deviceId));
      if (entry === undefined && !isAside) await h().optional('keptSecret')?.tried(name, value);
      // Before the value goes: whoever put it in stands in the log also when nobody hears what became of it (SEC-005).
      const waits = h().store.tx((t) => {
        // Xinu Host lets in by itself what waited aside. A connection has one writer, so nothing of one waits there.
        if (account !== null) requireTheirs(t, { id: c.deviceId, kind: c.kind });
        const waits = isHeld(t, c.deviceId);
        const body = { name, deviceId: c.deviceId, ...(waits ? { waits } : {}) };
        h().port('audit').append(t, { kind: 'secret', body });
        if (name.startsWith('provider.')) noteSignIn(t, name, h().clock.now());
        if (!waits) p.newcomers.did(t, c.deviceId, { route: 'POST /secrets/{name}', what: name });
        return waits;
      });
      try {
        // The values of a connection are entered by the part that also changes them, so that none is lost between two writers.
        if (account !== null && connections !== null) {
          await connections.enter(account, entry, value);
          return waits;
        }
        const given = entry === undefined ? value : JSON.stringify({ entry, value });
        if (waits) await carrier?.aside(name, given, c.deviceId);
        else await carrier?.put(name, given);
        return waits;
      } catch (e) {
        if (waits && e instanceof XinuError && e.code === 'conflict')
          throw new XinuError(
            'policy_blocked',
            h().store.readTx((r) => sayFirst(r, { id: c.deviceId, kind: c.kind })),
            { reason: 'not_yours_yet' },
          );
        // Whatever was said could quote the value.
        const code = e instanceof XinuError ? e.code : 'tool_failed';
        throw new XinuError(code, 'the secret was not stored');
      }
    },
    handle(t, { params }, c, waits) {
      const name = params['name'] ?? '';
      if (waits !== true) {
        h().optional('keptSecret')?.kept(t, name);
        if (name === 'backup.key') h().optional('installation')?.tookKey(t);
        if (name === INCOMING_KEY) h().port('restoreParts').tookKey(t);
        return { status: 200, response: {} };
      }
      p.newcomers.did(t, c.deviceId, { route: 'POST /secrets/{name}', what: `${ASIDE}${name}` });
      return { status: 200, response: { waits: true } };
    },
  });
}
