import type {
  DropApprovalRequest,
  EnrolAnswer,
  EnrolRequest,
  Operation,
  PushRequest,
  SecretRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type CheckedOffer, Offers } from '../offers.ts';
import { linkKeyIn } from '../pairing.ts';
import type { Parts } from '../parts.ts';

const OF_ACCOUNT = /^connector\.(acc_[0-9A-HJKMNP-TV-Z]{26})$/;
/** Whatever was said could quote the value. */
const withoutValue = (e: unknown): XinuError =>
  new XinuError(e instanceof XinuError ? e.code : 'tool_failed', 'the secret was not stored');

/** Devices and their keys, push addresses, and secrets on their way to the helper. */
export function mountDevices(p: Parts): void {
  const h = p.host;
  const { devices, offers, ownerSigned } = p;

  const settle = (deviceId: string): void => {
    offers.settle(deviceId);
    devices.sendHostCalls();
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
        const { deviceId, approveKeyId: keyId = null, existed } = found;
        offers.note(t, { deviceId, keyId, existed });
        return found;
      });
      try {
        await offers.atHost(checked, body.owner);
      } catch (e) {
        settle(checked.deviceId);
        throw e;
      }
      return checked;
    },
    undo(prepared) {
      settle((prepared as CheckedOffer).deviceId);
    },
    handle(t, { body }, c, prepared) {
      const { offer, deviceId, signKeyId, approveKeyId: keyId, existed } = prepared as CheckedOffer;
      const there = devices.bySignKey(t, signKeyId);
      // The helper took its time: the device can have been revoked, or enrolled by another offer.
      if (existed ? there?.id !== deviceId || there.revoked : there !== null && !there.revoked) {
        throw new XinuError('conflict', 'the device changed meanwhile. Show a new offer');
      }
      devices.enrol(t, {
        ...{ id: deviceId, name: offer.name, kind: offer.kind, signPub: offer.signPub, signKeyId },
        ...{ hostInstalled: offer.hostInstalled, hostTag: body.hostTag },
        ...linkKeyIn(offer),
      });
      if (keyId !== undefined && offer.approvePub !== undefined) {
        devices.addApprovalKey(t, {
          ...{ deviceId, keyId, pub: offer.approvePub, state: 'pending' },
          ...{ owner: JSON.stringify(body.owner), offer: JSON.stringify(offer) },
        });
      }
      devices.tellEnrolled(t, deviceId, { by: c.deviceId, signedBy: body.owner.keyId });
      offers.clearNote(t, deviceId);
      return { status: 201, response: { deviceId } };
    },
    after: () => devices.watchLate(),
  });

  mount<RouteInput<Operation>, { deviceId: string }>('POST /devices/{id}/revoke', {
    handle(t, { params }, c) {
      const deviceId = params['id'] ?? '';
      devices.revokeIn(t, deviceId, c.deviceId);
      return { status: 200, response: { deviceId } };
    },
  });

  mount<RouteInput<DropApprovalRequest>, { deviceId: string }>('POST /devices/{id}/drop-approval', {
    handle(t, { params, body }, c) {
      const deviceId = params['id'] ?? '';
      const { keyId, hostInstalled } = body;
      devices.dropIn(t, {
        ...{ deviceId, keyId, by: c.deviceId },
        ...(hostInstalled === true ? { hostInstalled } : {}),
      });
      return { status: 200, response: { deviceId } };
    },
  });

  mount<RouteInput<PushRequest>, object>('POST /push/register', {
    handle(t, { body }, c) {
      const { kind, token, environment, topic, pushKey, runId = null, buildExpiresAt } = body;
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
  });

  mount<RouteInput<SecretRequest>, object>('POST /secrets/{name}', {
    async prepare({ params, body }) {
      const { entry, value } = body;
      const account = OF_ACCOUNT.exec(params['name'] ?? '')?.[1];
      const connections = account === undefined ? null : await p.owners.port('connections');
      // The values of a connection are entered by the part that also changes them, so that none is lost between two writers.
      if (account !== undefined && connections !== null) {
        try {
          return await connections.enter(account, entry, value);
        } catch (e) {
          throw withoutValue(e);
        }
      }
      const carrier = await p.owners.port('secretCarrier');
      if (carrier === null)
        throw new XinuError('unsupported', 'nothing keeps secrets until Xinu Host is there');
      try {
        await carrier.put(
          params['name'] ?? '',
          entry === undefined ? value : JSON.stringify({ entry, value }),
        );
      } catch (e) {
        throw withoutValue(e);
      }
    },
    handle: () => ({ status: 200, response: {} }),
  });
}
