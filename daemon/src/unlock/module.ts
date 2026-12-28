import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import { Attempts } from './attempts.ts';
import { LOCK } from './open.ts';
import { ownTalk } from './own-talk.ts';
import { isPaused, tellPaused } from './paused.ts';
import { Pin } from './pin.ts';
import type { GivenOrder, Tried } from './ports.ts';
import { Requests } from './requests.ts';
import { mountLock } from './routes.ts';
import { Sessions } from './sessions.ts';
import { isLockOn, lockSettings } from './settings.ts';

/** The proof of an order is false, or its session is over. Whatever else is thrown is a fault. */
const ANSWERS: ReadonlySet<string> = new Set(['bad_signature', 'needs_approval']);
/** What waits is told once more after a day. */
const LOOK_MS = 5 * 60_000;
/** With these a request begins to wait, or ends. */
const TELLS: ReadonlySet<string> = new Set(['card.created', 'card.updated', 'run.state']);

/**
 * R-703, R-704: the owner opens their app with face, finger or PIN, and what they order in it is authorised. What comes by
 * another way waits for them, and they are told who tried.
 *
 * Nothing depends on it. Where it is off, or a part of it fails, an order is one without a proof, so each act asks for the
 * owner's signature as it did before there was a lock.
 */
export function unlockModule(): DaemonModule {
  let host: Host;
  let requests: Requests;
  let timer: { cancel(): void } | null = null;
  let unfollow: (() => void) | null = null;
  const h = (): Host => host;

  /** What the lock adds to the work of somebody else must not end that work. What it says to an app goes through. */
  const orElse = <T>(what: string, other: T, fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof XinuError && ANSWERS.has(e.code)) throw e;
      host.log.error('unlock.fault', e, { what });
      return other;
    }
  };

  const tell = (): void => {
    orElse('tell', undefined, () => {
      host.store.tx((t) => {
        if (isLockOn(t)) requests.tell(t);
      });
    });
  };
  const look = (): void => {
    tell();
    timer = host.clock.setTimer(LOOK_MS, look);
  };

  return {
    name: 'unlock',
    core: false,
    requires: ['identity', 'ownerSigned', 'devices', 'audit', 'engine'],
    wire(given) {
      host = given;
      const { clock } = given;
      const sessions = new Sessions(clock);
      const attempts = new Attempts(clock);
      const pin = new Pin({ clock, identity: () => h().port('identity') });
      requests = new Requests({ host: h, sessions, attempts });
      mountLock({ host: h, sessions, pin, attempts, requests });
      if (!LOCK.open) return;

      const noteForged = (o: GivenOrder): void => {
        if (!h().store.readTx((r) => isLockOn(r) && sessions.isForged(r, o))) return;
        h().store.tx((t) => {
          const name = t.prepare('SELECT name FROM devices WHERE id = ?').get([o.deviceId])?.['name'];
          const who = String(name ?? 'A device');
          attempts.note(t, {
            ...{ kind: 'imitator', way: o.way ?? 'app', who, deviceId: o.deviceId },
            ...{ done: 'The order was refused: its proof was false.', isUrgent: true },
          });
        });
      };
      given.provide('ownerSessions', {
        settings: lockSettings,
        anyOpen: (r) => sessions.anyOpen(r),
        isPaused: (r, run) => orElse('paused', false, () => isLockOn(r) && isPaused(r, run, sessions)),
        tellPaused,
        check(o) {
          orElse('check', undefined, () => {
            noteForged(o);
          });
        },
        proofOf: (t, o) => orElse('proof', null, () => (isLockOn(t) ? sessions.proofOf(t, o) : null)),
        ownTalk: (t, q) =>
          orElse('own_talk', null, () => (isLockOn(t) ? t.savepoint(() => ownTalk(t, h(), q)) : null)),
      });
      given.provide('ownerAttempts', {
        note: (t, tried: Tried) => orElse('attempts', '', () => t.savepoint(() => attempts.note(t, tried))),
        isBlocked: (r, way, address) => orElse('blocked', false, () => attempts.isBlocked(r, way, address)),
      });
      // In the transaction that takes the trust away, so a lost phone orders nothing from that moment on.
      given.extend('devices', (d) => {
        d.onRevoked((t, deviceId) => {
          // The device is out whatever happens here: a session of one that is not enrolled proves nothing.
          orElse('revoked', undefined, () => {
            t.savepoint(() => {
              sessions.endAll(t, deviceId, 'revoked');
              t.prepare('UPDATE unlock_devices SET code_pub = NULL WHERE device_id = ?').run([deviceId]);
            });
          });
        });
      });
    },
    work() {
      if (LOCK.open) {
        unfollow ??= host.store.onCommit((events) => {
          if (events.some((e) => TELLS.has(e.type))) queueMicrotask(tell);
        });
        look();
      }
      return Promise.resolve();
    },
    stop() {
      unfollow?.();
      unfollow = null;
      timer?.cancel();
      timer = null;
      return Promise.resolve();
    },
  };
}
