import type {
  ClosedAnswerRequest,
  ClosedRequests,
  FaceFailedRequest,
  JsonObject,
  LockAnswer,
  OwnerBody,
  PinAnswer,
  PinRequest,
  SignedOperation,
  UnlockAnswer,
  UnlockRequest,
} from '@xinu/proto';
import { deriveBundle, readKey } from '../backup/recovery-key.ts';
import { placeOf } from '../backup/known.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { requireTheirs } from '../gateway/held.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import type { RouteId } from '@xinu/proto';
import { type RouteHandler, type RouteInput, mount as mountRoute } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { outsideName } from '../policy/outside-name.ts';
import { lastNotice, putSure } from '../tries/notices.ts';
import type { Hashed, Pin, Tried } from './pin.ts';
import { endPaused } from './paused.ts';
import type { Requests } from './requests.ts';
import type { Sessions } from './sessions.ts';
import { LOCK } from './open.ts';
import { GOES_ON, HARMLESS, RINGS, isLockOn, lockSettings, setLock } from './settings.ts';

export interface LockParts {
  host: () => Host;
  sessions: Sessions;
  pin: Pin;
  requests: Requests;
  /** `xinu lock off`: an app that opens hears of it at once. */
  takeOff: () => void;
  /** The owner has switched the lock off in an app. */
  endLock: (t: Tx) => void;
}

const CHANGED = 'lock_changed';
const nameOf = (r: Reader, id: string): string =>
  String(r.prepare('SELECT name FROM devices WHERE id = ?').get([id])?.['name'] ?? 'A device');
/** What the gateway has checked and spent already. */
function signedOf<K extends OwnerBody['kind']>(
  c: CallContext,
  kind: K,
): Extract<OwnerBody, { kind: K }> | null {
  const { signed } = c;
  return signed?.kind === kind ? (signed as Extract<OwnerBody, { kind: K }>) : null;
}
const need = <T>(v: T | null): T => {
  if (v === null) throw new XinuError('needs_approval', 'the owner signs this with their face or finger');
  return v;
};

interface PinGiven {
  old: Hashed | null;
  fresh: Hashed | null;
  /** The fingerprint of the recovery key that was typed. */
  key: string | null;
}
/** For an owner whose face or finger does not work, and who has forgotten the PIN. */
function requireRecovery(r: Reader, key: string): void {
  const place = placeOf(r);
  if (place === null) throw new XinuError('unsupported', 'There is no recovery key yet');
  if (key !== place.fingerprint)
    throw new XinuError('invalid_argument', 'this is not the recovery key of this Xinu Bot');
}

/** In a build without the lock an app hears that there is none, as from an older Mac, and works as it did. */
const requireLock = (): void => {
  if (!LOCK.open) throw new XinuError('unsupported', 'This Xinu Bot has no lock for its apps yet');
};
function mount<Q extends RouteInput, R>(route: RouteId, r: RouteHandler<Q, R>): void {
  mountRoute<Q, R>(route, {
    ...r,
    prepare(q, c) {
      requireLock();
      return r.prepare?.(q, c) ?? Promise.resolve(null);
    },
    handle(t, q, c, prepared) {
      requireLock();
      return r.handle(t, q, c, prepared);
    },
  });
}

/** The lock of the owner's apps: sessions, the PIN, what waits, and who tried (R-703, R-704). */
export function mountLock(p: LockParts): void {
  const h = p.host;
  const { sessions, pin, requests } = p;
  const ok: { status: number; response: JsonObject } = { status: 200, response: {} };
  const noted = (t: Tx, body: JsonObject): void => {
    h().port('audit').append(t, { kind: 'policy', body });
  };

  /** Every device shows it, so that the owner sees what somebody else has done with one of them. */
  const changed = (t: Tx, what: string, deviceId: string): void => {
    const text = `${what} on “${outsideName(nameOf(t, deviceId))}”. If that was not you, remove that device and set a new PIN.`;
    const last = lastNotice(t, CHANGED);
    if (last?.isOpen === true) t.updateCard(last.id, { state: 'resolved', resolvedBy: null });
    putSure(t, h(), { code: CHANGED, text });
  };

  const salt = (): string | null => h().store.readTx((r) => pin.saltOf(r));

  /** Checks a PIN, and keeps a wrong one for the page "Who tried". One that is typed while it rests is not even compared. */
  function tried(t: Tx, deviceId: string, given: Hashed | null): Tried {
    if (pin.held(t, deviceId) !== null) return pin.check(t, deviceId, given);
    const said = pin.check(t, deviceId, given);
    const rests = said.state === 'rests';
    if (said.state === 'right') return said;
    h()
      .optional('ownerAttempts')
      ?.note(t, {
        ...{ kind: 'wrong_pin', way: 'app', who: nameOf(t, deviceId), deviceId },
        done: rests
          ? 'The PIN does not work on that device any more until your face or finger has opened the app there.'
          : 'The app stayed closed.',
        ...(rests ? { isUrgent: true } : {}),
      });
    return said;
  }

  mount<RouteInput, LockAnswer>('GET /lock', {
    prepare() {
      p.takeOff();
      return Promise.resolve(null);
    },
    handle(t, _, { deviceId }) {
      const wait = pin.held(t, deviceId);
      return {
        status: 200,
        response: {
          ...{ ...lockSettings(t), hasPin: pin.isSet(t), pinRests: wait?.state === 'rests' },
          ...{ harmless: HARMLESS, goesOn: [...GOES_ON, RINGS] },
          ...(wait?.waitUntil === undefined ? {} : { waitUntil: wait.waitUntil }),
        },
      };
    },
  });

  mount<RouteInput<UnlockRequest>, UnlockAnswer>('POST /lock/unlock', {
    prepare: async ({ body }) => (body.pin === undefined ? null : pin.hashed(salt(), body.pin)),
    handle(t, { body }, { deviceId, kind }, prepared) {
      if (kind !== 'phone' && kind !== 'mac')
        throw new XinuError('unsupported', 'only an app opens with a face, a finger or a PIN');
      const { isOn, idleMinutes } = lockSettings(t);
      if (!isOn) throw new XinuError('unsupported', 'You have switched the lock off', { reason: 'lock_off' });
      const { opened } = body;
      let { session } = body;
      if (opened !== undefined) {
        const signed = h().port('ownerSigned');
        const said = signed.verify(t, opened, ['unlock'], deviceId);
        signed.spend(t, opened, said);
        session = { id: said.sessionId, pub: said.sessionPub };
      } else {
        requireTheirs(t, { id: deviceId, kind });
        if (body.pin === undefined || !pin.isSet(t))
          throw new XinuError('needs_approval', 'the owner opens the app with their face or finger');
        const { state, ...rest } = tried(t, deviceId, prepared as Hashed | null);
        if (state !== 'right') return { status: 200, response: { state, ...rest } };
      }
      if (session === undefined)
        throw new XinuError('invalid_argument', 'the session needs an id and the public half of its key');
      sessions.open(t, { deviceId, ...session });
      endPaused(t);
      noted(t, { lock: 'opened', deviceId, by: opened === undefined ? 'pin' : 'face' });
      ownerActed(t, deviceId, h().clock.now());
      return { status: 200, response: { state: 'open', sessionId: session.id, idleMinutes } };
    },
  });

  mount<RouteInput<SignedOperation>, JsonObject>('POST /lock/settings', {
    handle(t, _, c) {
      const { rev, isOn, idleMinutes, pausesStanding } = need(signedOf(c, 'lock'));
      const all = { rev, isOn, idleMinutes, pausesStanding };
      setLock(t, all, h().clock.now());
      if (!isLockOn(t)) p.endLock(t);
      changed(
        t,
        isOn ? 'How your apps open was changed' : 'The lock of your apps was switched off',
        c.deviceId,
      );
      noted(t, { lock: 'settings', deviceId: c.deviceId, ...all });
      return ok;
    },
  });

  mount<RouteInput<PinRequest>, PinAnswer>('POST /lock/pin', {
    prepare: async ({ body: { old, recoveryKey, pin: wanted } }): Promise<PinGiven> => ({
      old: old === undefined ? null : await pin.hashed(salt(), old),
      fresh: wanted === undefined ? null : await pin.fresh(wanted),
      key: recoveryKey === undefined ? null : (await deriveBundle(readKey(recoveryKey))).fingerprint,
    }),
    handle(t, _, c, prepared) {
      const { old, fresh, key } = prepared as PinGiven;
      const { deviceId, kind } = c;
      const signed = signedOf(c, 'pin');
      if (signed !== null) {
        if ((signed.purpose === 'set') !== (fresh !== null))
          throw new XinuError('approval_mismatch', 'the owner signed something else for the PIN');
      } else {
        requireTheirs(t, { id: deviceId, kind });
        if (key !== null) requireRecovery(t, key);
        else {
          if (!pin.isSet(t)) need(null);
          const { state, ...rest } = tried(t, deviceId, old);
          if (state !== 'right') return { status: 200, response: { state, ...rest } };
        }
      }
      if (fresh !== null) pin.set(t, fresh);
      else pin.end(t);
      noted(t, { lock: fresh === null ? 'pin_off' : 'pin_set', deviceId });
      changed(
        t,
        fresh === null ? 'The PIN for your apps was taken away' : 'A new PIN for your apps was set',
        deviceId,
      );
      return { status: 200, response: { state: fresh === null ? 'off' : 'set' } };
    },
  });

  mount<RouteInput<FaceFailedRequest>, JsonObject>('POST /lock/face-failed', {
    handle(t, { body: { requestId } }, { deviceId }) {
      h()
        .optional('ownerAttempts')
        ?.note(t, {
          ...{ kind: 'face_failed', way: requestId === undefined ? 'app' : 'notice', deviceId },
          who: nameOf(t, deviceId),
          done: requestId === undefined ? 'The app stayed closed.' : 'The request was not carried out.',
        });
      return ok;
    },
  });

  mount<RouteInput, ClosedRequests>('GET /lock/requests', {
    handle: (t, _, { deviceId }) => ({ status: 200, response: { requests: requests.list(t, deviceId) } }),
  });
  mount<RouteInput<ClosedAnswerRequest>, { threadId: string; isNew: boolean; ended: string[] }>(
    'POST /lock/requests/{id}',
    {
      handle(t, { params, body }, { deviceId }) {
        const { clientOpId: op, isMine, session } = body;
        const id = params['id'] ?? '';
        if (!isMine) return { status: 200, response: { ...requests.notMe(t, id, deviceId), isNew: false } };
        if (session === undefined)
          throw new XinuError('needs_approval', 'Open the app with your face or finger first', {
            reason: 'app_closed',
          });
        ownerActed(t, deviceId, h().clock.now());
        return { status: 200, response: { ...requests.mine(t, { id, deviceId, op, session }), ended: [] } };
      },
      after({ threadId, isNew, ended }, { deviceId }) {
        const engine = h().port('engine');
        for (const run of ended) if (engine.underWay(run)) engine.cancel(run, deviceId);
        if (isNew) engine.notify(threadId);
      },
      present: (_, { threadId }) => ({ threadId }),
    },
  );
}
