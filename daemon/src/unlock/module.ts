import type { DaemonModule, Host } from '../host.ts';
import { setClosedHold } from '../policy/index.ts';
import { Attempts } from './attempts.ts';
import { Held } from './held.ts';
import { isPaused, tellPaused } from './paused.ts';
import { Pin } from './pin.ts';
import './ports.ts';
import { mountLock } from './routes.ts';
import { Sessions } from './sessions.ts';
import { lockSettings } from './settings.ts';

/** How often requests whose time is over are looked for. */
const LOOK_MS = 5 * 60_000;

/**
 * R-703, R-704: the owner opens their app with face, finger or PIN, and what they order in it is authorised. What comes by
 * another way waits for them, and they are told who tried. It is core: without it nothing could tell an order of the owner's
 * from one that came while the app was closed.
 */
export function unlockModule(): DaemonModule {
  let host: Host;
  let held: Held;
  let timer: { cancel(): void } | null = null;
  const h = (): Host => host;

  const look = (): void => {
    try {
      host.store.tx((t) => {
        held.sweep(t);
      });
    } catch (e) {
      host.log.error('unlock.sweep', e);
    }
    timer = host.clock.setTimer(LOOK_MS, look);
  };

  return {
    name: 'unlock',
    core: true,
    requires: ['identity', 'ownerSigned', 'devices', 'audit', 'engine'],
    wire(given) {
      host = given;
      const { clock } = given;
      const sessions = new Sessions(clock);
      const attempts = new Attempts(clock);
      const pin = new Pin({ clock, identity: () => h().port('identity') });
      held = new Held({ host: h, sessions, attempts });
      given.provide('ownerSessions', {
        settings: lockSettings,
        anyOpen: (r) => sessions.anyOpen(r),
        isPaused: (r, run) => isPaused(r, run, sessions),
        tellPaused,
        check(o) {
          if (!h().store.readTx((r) => sessions.isForged(r, o))) return;
          h().store.tx((t) => {
            const name = t.prepare('SELECT name FROM devices WHERE id = ?').get([o.deviceId])?.['name'];
            attempts.note(t, {
              ...{
                kind: 'imitator',
                way: o.way ?? 'app',
                who: String(name ?? 'A device'),
                deviceId: o.deviceId,
              },
              ...{ done: 'The order was refused: its proof was false.', isUrgent: true },
            });
          });
        },
        proofOf: (t, o) => sessions.proofOf(t, o),
      });
      given.provide('ownerAttempts', attempts);
      given.provide('heldRequests', held);
      setClosedHold((t, messageId) => void held.holdMessage(t, messageId));
      // In the transaction that takes the trust away, so a lost phone orders nothing from that moment on.
      given.extend('devices', (d) => {
        d.onRevoked((t, deviceId) => {
          sessions.endAll(t, deviceId, 'revoked');
          t.prepare('UPDATE unlock_devices SET code_pub = NULL WHERE device_id = ?').run([deviceId]);
        });
      });
      mountLock({ host: h, sessions, pin, attempts, held });
    },
    reconcile() {
      look();
      return Promise.resolve();
    },
    stop() {
      timer?.cancel();
      timer = null;
      return Promise.resolve();
    },
  };
}
