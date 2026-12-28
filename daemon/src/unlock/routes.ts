import type {
  AttemptsAnswer,
  BlockRequest,
  ClosedAnswerRequest,
  ClosedRequests,
  FaceFailedRequest,
  JsonObject,
  LetBackRequest,
  LockAnswer,
  OwnerBody,
  PinAnswer,
  PinRequest,
  SessionRequest,
  SignedOperation,
  UnlockAnswer,
  UnlockRequest,
} from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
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
import type { Attempts } from './attempts.ts';
import type { Hashed, Pin, Tried } from './pin.ts';
import { endPaused } from './paused.ts';
import type { Requests } from './requests.ts';
import { type OpenedBy, type Sessions, isPoint } from './sessions.ts';
import { LOCK } from './open.ts';
import { GOES_ON, HARMLESS, RINGS, isLockOn, lockSettings, setLock } from './settings.ts';

export interface LockParts {
  host: () => Host;
  sessions: Sessions;
  pin: Pin;
  attempts: Attempts;
  requests: Requests;
}

const nameOf = (r: Reader, id: string): string =>
  String(r.prepare('SELECT name FROM devices WHERE id = ?').get([id])?.['name'] ?? 'A device');
const codeOf = (r: Reader, id: string): string | null => {
  const pub = r.prepare('SELECT code_pub FROM unlock_devices WHERE device_id = ?').get([id])?.['code_pub'];
  return typeof pub === 'string' ? pub : null;
};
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
  const { sessions, pin, attempts, requests } = p;
  const ok: { status: number; response: JsonObject } = { status: 200, response: {} };
  const noted = (t: Tx, body: JsonObject): void => {
    h().port('audit').append(t, { kind: 'policy', body });
  };

  const salt = (): string | null => h().store.readTx((r) => pin.saltOf(r));

  /** Checks a PIN, and keeps a wrong one for the page "Who tried". */
  function tried(t: Tx, deviceId: string, given: Hashed | null): Tried {
    const said = pin.check(t, deviceId, given);
    if (
      said.state === 'wrong_pin' ||
      (said.state === 'locked' && given !== null && isNewlyLocked(t, deviceId))
    ) {
      const isLocked = said.state === 'locked';
      if (isLocked) sessions.endAll(t, deviceId, 'locked');
      attempts.note(t, {
        ...{ kind: 'wrong_pin', way: 'app', who: nameOf(t, deviceId), deviceId },
        done: isLocked
          ? 'That device is locked now. Your other device or your recovery key opens it.'
          : 'The app stayed closed.',
        ...(isLocked ? { isUrgent: true } : {}),
      });
    }
    return said;
  }
  const isNewlyLocked = (r: Reader, deviceId: string): boolean =>
    r
      .prepare('SELECT 1 AS n FROM unlock_devices WHERE device_id = ? AND locked_at = ?')
      .get([deviceId, h().clock.now()]) !== undefined;

  /** With two proofs asked, less than both changes nothing about the lock. */
  function requireBoth(r: Reader, deviceId: string): void {
    if (lockSettings(r).alsoPin && pin.isSet(r) && !sessions.isOpenOn(r, deviceId))
      throw new XinuError('policy_blocked', 'Open the app with your PIN too, and change it then', {
        reason: 'app_closed',
      });
  }

  mount<RouteInput, LockAnswer>('GET /lock', {
    handle(t, _, { deviceId }) {
      const s = lockSettings(t);
      const wait = pin.held(t, deviceId);
      const lockedDevices = t
        .prepare(
          `SELECT d.id, d.name FROM unlock_devices u JOIN devices d ON d.id = u.device_id
           WHERE u.locked_at IS NOT NULL AND d.state = 'enrolled' ORDER BY u.locked_at LIMIT 64`,
        )
        .all()
        .map((d) => ({ id: String(d['id']), name: String(d['name']) }));
      return {
        status: 200,
        response: {
          ...{ ...s, hasPin: pin.isSet(t), isLocked: wait?.state === 'locked', lockedDevices },
          ...{ harmless: HARMLESS, goesOn: [...GOES_ON, RINGS] },
          ...(wait?.waitUntil === undefined ? {} : { waitUntil: wait.waitUntil }),
        },
      };
    },
  });

  mount<RouteInput<UnlockRequest>, UnlockAnswer>('POST /lock/unlock', {
    prepare: async ({ body }) => (body.pin === undefined ? null : pin.hashed(salt(), body.pin)),
    handle(t, { body }, c, prepared) {
      const { deviceId, kind } = c;
      if (kind !== 'phone' && kind !== 'mac')
        throw new XinuError('unsupported', 'only an app opens with a face, a finger or a PIN');
      const s = lockSettings(t);
      if (!s.isOn)
        throw new XinuError('unsupported', 'You have switched the lock off', { reason: 'lock_off' });
      const hasPin = pin.isSet(t);
      const wait = pin.held(t, deviceId);
      // Ten wrong PINs lock the device for the face too: whoever typed them may have both.
      if (wait?.state === 'locked') return { status: 200, response: { state: 'locked' } };

      const { opened } = body;
      let by: OpenedBy = 'pin';
      let session = body.session;
      let spend = (): void => undefined;
      if (opened !== undefined) {
        const signed = h().port('ownerSigned');
        const codePub = codeOf(t, deviceId);
        const isCode = codePub !== null && opened.keyId === keyIdOf(codePub);
        if (isCode && !s.passcode)
          throw new XinuError('policy_blocked', 'The code of this device does not open the app', {
            reason: 'passcode_off',
          });
        const said = isCode
          ? signed.verifyCode(t, opened, { id: deviceId, kind, codePub })
          : signed.verify(t, opened, ['unlock'], deviceId);
        by = isCode ? 'code' : 'face';
        session = { id: said.sessionId, pub: said.sessionPub };
        spend = () => {
          signed.spend(t, opened, said);
        };
      } else {
        requireTheirs(t, { id: deviceId, kind });
        if (!hasPin)
          throw new XinuError('needs_approval', 'the owner opens the app with their face or finger');
        if (s.alsoPin)
          throw new XinuError('needs_approval', 'the PIN is asked beside the face or finger, not instead');
      }
      const isAsked = hasPin && (opened === undefined || s.alsoPin);
      if (isAsked) {
        if (body.pin === undefined) return { status: 200, response: { state: 'needs_pin' } };
        const { state, ...rest } = tried(t, deviceId, prepared as Hashed | null);
        if (state !== 'right') return { status: 200, response: { state, ...rest } };
        if (by !== 'pin') by = `${by}_and_pin` as OpenedBy;
      }
      if (session === undefined)
        throw new XinuError('invalid_argument', 'the session needs an id and the public half of its key');
      spend();
      sessions.open(t, { deviceId, ...session, by });
      endPaused(t);
      noted(t, { lock: 'opened', deviceId, by });
      ownerActed(t, deviceId, h().clock.now());
      return {
        status: 200,
        response: { state: 'open', sessionId: session.id, idleMinutes: s.idleMinutes },
      };
    },
  });

  mount<RouteInput<SessionRequest>, { open: boolean }>('POST /lock/used', {
    handle: (t, { body }, { deviceId }) => ({
      status: 200,
      response: { open: sessions.use(t, deviceId, body.sessionId) },
    }),
  });
  mount<RouteInput<SessionRequest>, JsonObject>('POST /lock/end', {
    handle(t, { body }, { deviceId }) {
      sessions.end(t, deviceId, body.sessionId);
      return ok;
    },
  });

  mount<RouteInput<SignedOperation>, JsonObject>('POST /lock/settings', {
    handle(t, _, c) {
      const { isOn, idleMinutes, alsoPin, passcode, pausesStanding } = need(signedOf(c, 'lock'));
      requireBoth(t, c.deviceId);
      if (alsoPin && !pin.isSet(t)) throw new XinuError('invalid_argument', 'set a PIN first');
      const all = { isOn, idleMinutes, alsoPin, passcode, pausesStanding };
      setLock(t, all, h().clock.now());
      if (!isLockOn(t)) sessions.endEvery(t);
      noted(t, { lock: 'settings', deviceId: c.deviceId, ...all });
      return ok;
    },
  });

  mount<RouteInput<PinRequest>, PinAnswer>('POST /lock/pin', {
    async prepare({ body }) {
      return {
        old: body.old === undefined ? null : await pin.hashed(salt(), body.old),
        fresh: body.pin === undefined ? null : await pin.fresh(body.pin),
      };
    },
    handle(t, _, c, prepared) {
      const { old, fresh } = prepared as { old: Hashed | null; fresh: Hashed | null };
      const { deviceId, kind } = c;
      if (pin.held(t, deviceId)?.state === 'locked') return { status: 200, response: { state: 'locked' } };
      const signed = signedOf(c, 'pin');
      if (signed !== null) {
        if ((signed.purpose === 'set') !== (fresh !== null))
          throw new XinuError('approval_mismatch', 'the owner signed something else for the PIN');
        requireBoth(t, deviceId);
      } else {
        requireTheirs(t, { id: deviceId, kind });
        if (!pin.isSet(t)) need(null);
        const { state, ...rest } = tried(t, deviceId, old);
        if (state !== 'right') return { status: 200, response: { state, ...rest } };
      }
      const now = h().clock.now();
      if (fresh !== null) pin.set(t, fresh);
      else {
        pin.end(t);
        setLock(t, { ...lockSettings(t), alsoPin: false }, now);
      }
      noted(t, { lock: fresh === null ? 'pin_off' : 'pin_set', deviceId });
      return { status: 200, response: { state: fresh === null ? 'off' : 'set' } };
    },
  });

  mount<RouteInput<LetBackRequest>, JsonObject>('POST /lock/let-back', {
    async prepare({ body }) {
      if (body.recoveryKey === undefined) return null;
      return (await deriveBundle(readKey(body.recoveryKey))).fingerprint;
    },
    handle(t, { body }, c, prepared) {
      const signed = signedOf(c, 'let_back');
      if (signed !== null) {
        if (signed.lockedDevice !== body.deviceId)
          throw new XinuError('approval_mismatch', 'the owner signed this for another device');
        if (body.deviceId === c.deviceId)
          throw new XinuError(
            'policy_blocked',
            'Another device of yours opens this one, or your recovery key',
          );
        if (pin.held(t, c.deviceId)?.state === 'locked')
          throw new XinuError('policy_blocked', 'This device is locked itself');
      } else {
        const place = placeOf(t);
        if (place === null) throw new XinuError('unsupported', 'There is no recovery key yet');
        if (typeof prepared !== 'string' || prepared !== place.fingerprint)
          throw new XinuError('invalid_argument', 'this is not the recovery key of this Xinu Bot');
      }
      pin.letBack(t, body.deviceId);
      noted(t, { lock: 'let_back', deviceId: c.deviceId, opened: body.deviceId });
      return ok;
    },
  });

  mount<RouteInput<SignedOperation>, JsonObject>('POST /lock/device-code', {
    handle(t, _, c) {
      const { pub } = need(signedOf(c, 'unlock_key'));
      if (!isPoint(pub)) throw new XinuError('invalid_argument', 'this is no public key');
      t.prepare(
        `INSERT INTO unlock_devices (device_id, proves, code_pub, wrong_pins, created_at) VALUES (?1, 0, ?2, 0, ?3)
         ON CONFLICT (device_id) DO UPDATE SET code_pub = ?2`,
      ).run([c.deviceId, pub, h().clock.now()]);
      noted(t, { lock: 'device_code', deviceId: c.deviceId });
      return ok;
    },
  });

  mount<RouteInput<FaceFailedRequest>, JsonObject>('POST /lock/face-failed', {
    handle(t, { body: { requestId } }, { deviceId }) {
      attempts.note(t, {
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

  mount<RouteInput, AttemptsAnswer>('GET /lock/attempts', {
    handle: (t) => ({ status: 200, response: { attempts: attempts.list(t) } }),
  });
  mount<RouteInput<BlockRequest>, JsonObject>('POST /lock/attempts/{id}/block', {
    handle(t, { params, body: { blocked } }, { deviceId }) {
      const id = params['id'] ?? '';
      attempts.block(t, id, blocked);
      noted(t, { lock: blocked ? 'blocked' : 'unblocked', try: id, deviceId });
      return ok;
    },
  });
}
