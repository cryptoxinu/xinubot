import { existsSync, rmSync } from 'node:fs';
import { onSheetDue } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host } from '../host.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Tx } from '../store/index.ts';
import { WHILE_CLOSED } from '../policy/closed-app.ts';
import { putSure, tell as tellOne } from '../tries/notices.ts';
import { LOCK } from './open.ts';
import { tellLeft } from './left-at-work.ts';
import { ownTalk } from './own-talk.ts';
import { endPaused, isPaused, tellPaused } from './paused.ts';
import { Pin } from './pin.ts';
import type { GivenOrder } from './ports.ts';
import { Requests } from './requests.ts';
import { mountLock } from './routes.ts';
import { Sessions } from './sessions.ts';
import { isLockOn, lockSettings, setLock } from './settings.ts';

/** The proof of an order is false, or its session is over. Whatever else is thrown is a fault. */
const ANSWERS: ReadonlySet<string> = new Set(['bad_signature', 'needs_approval']);
/** What waits is told once more after a day. */
const LOOK_MS = 5 * 60_000;
const SWITCHED_OFF =
  'The lock of your apps was switched off in the Terminal of the Mac that runs Xinu Bot. Each thing that needs your yes ' +
  'asks for it by itself again. If that was not you, change the password of that Mac.';
/** With these a request begins to wait, or ends. */
const TELLS: ReadonlySet<string> = new Set(['card.created', 'card.updated', 'run.state']);

/**
 * R-703, R-704: the owner opens their app with face, finger or PIN, and what they order in it is authorised. What comes by
 * another way waits for them.
 *
 * Nothing depends on it. Where it is off, or a part of it fails, an order is one without a proof, so each act asks for the
 * owner's signature as it did before there was a lock.
 */
export function unlockModule({ dir }: { dir?: Pick<DataDir, 'lockOff'> } = {}): DaemonModule {
  let host: Host;
  let requests: Requests;
  let sessions: Sessions;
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

  /** The gateway knows who has an app in front of them. Where it cannot say, nothing rests. */
  const isAppOpen = (): boolean => {
    const presence = host.optional('presence');
    return presence === null || presence.active().some((d) => d.canApprove);
  };
  const tell = (): void => {
    orElse('tell', undefined, () => {
      host.store.tx((t) => {
        if (!isLockOn(t)) return;
        requests.tell(t);
        if (isAppOpen()) endPaused(t);
      });
    });
  };
  /** The lock is off: nobody proves anything any more, and its notices go. What waits for a yes keeps its sheet. */
  const endLock = (t: Tx): void => {
    sessions.endEvery(t);
    tellOne(t, host, WHILE_CLOSED, null);
    endPaused(t);
  };
  /**
   * `xinu lock off`, for an owner whom no app lets in. Whoever has the account that runs Xinu Bot has all of it anyway, and
   * from here on every act asks for a signature as before.
   */
  const isOffAtTheMac = (): boolean => dir !== undefined && existsSync(dir.lockOff);
  /** It counts from the first order on: the work of a module begins up to a minute after the start, and not while paused. */
  const isOn = (r: Reader): boolean => isLockOn(r) && !isOffAtTheMac();
  const takeOff = (): void => {
    if (dir === undefined || !isOffAtTheMac()) return;
    orElse('lock_off', undefined, () => {
      host.store.tx((t) => {
        setLock(t, { ...lockSettings(t), isOn: false }, host.clock.now());
        endLock(t);
        putSure(t, host, { code: 'lock_off', text: SWITCHED_OFF });
        host.port('audit').append(t, { kind: 'policy', body: { lock: 'off_at_the_mac' } });
      });
      // Only now: with a fault before it the next look does it.
      rmSync(dir.lockOff, { force: true });
    });
  };
  const look = (): void => {
    takeOff();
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
      sessions = new Sessions(clock);
      const pin = new Pin({ clock, identity: () => h().port('identity') });
      requests = new Requests({ host: h, sessions });
      mountLock({ host: h, sessions, pin, requests, takeOff, endLock });
      if (!LOCK.open) return;

      const noteForged = (o: GivenOrder): void => {
        if (!h().store.readTx((r) => isOn(r) && sessions.isForged(r, o))) return;
        h().store.tx((t) => {
          const name = t.prepare('SELECT name FROM devices WHERE id = ?').get([o.deviceId])?.['name'];
          const who = String(name ?? 'A device');
          h()
            .optional('ownerAttempts')
            ?.note(t, {
              ...{ kind: 'imitator', way: o.way ?? 'app', who, deviceId: o.deviceId },
              ...{ done: 'The order was refused: its proof was false.', isUrgent: true },
            });
        });
      };
      onSheetDue('unlock', (t, a) => orElse('sheet', null, () => (isOn(t) ? requests.laterEnd(t, a) : null)));
      given.provide('ownerSessions', {
        isOn: (r) => orElse('settings', false, () => isOn(r)),
        isPaused: (r, run) => orElse('paused', false, () => isOn(r) && isPaused(r, run, isAppOpen)),
        tellPaused: (t, run) => {
          tellPaused(t, h(), run);
        },
        check(o) {
          orElse('check', undefined, () => {
            noteForged(o);
          });
        },
        proofOf: (t, o) => orElse('proof', null, () => (isOn(t) ? sessions.proofOf(t, o) : null)),
        ownTalk: (t, q) =>
          orElse('own_talk', null, () => (isOn(t) ? t.savepoint(() => ownTalk(t, h(), q)) : null)),
      });
      // In the transaction that takes the trust away, so a lost phone orders nothing from that moment on.
      given.extend('devices', (d) => {
        d.onRevoked((t, deviceId, { approvalOnly, isDisowned }) => {
          // The device is out whatever happens here: a session of one that is not enrolled proves nothing.
          orElse('revoked', undefined, () => {
            t.savepoint(() => {
              sessions.endAll(t, deviceId);
              if (!approvalOnly) tellLeft(t, h(), deviceId, isDisowned === true);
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
