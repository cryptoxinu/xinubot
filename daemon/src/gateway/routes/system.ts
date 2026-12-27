import type { Operation, SignedOperation } from '@xinu/proto';
import type { PauseSwitch } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Parts } from '../parts.ts';

/**
 * The first level of the kill switch (rule 23). The switch is written with the stored answer, so that a failure leaves
 * neither, and what the engine keeps in memory changes around that commit: up before a pause, down after a resume.
 *
 * Only a pause is never refused for a full disk: stopping is the one act that always works. It stands in memory until the
 * disk takes it.
 */
export function mountSystem(p: Parts): void {
  const h = p.host;
  const pause = (): PauseSwitch => h().port('pauseSwitch');
  const isFull = (e: unknown): boolean => e instanceof XinuError && e.code === 'disk_low';

  mount<RouteInput<Operation>, { paused: boolean }>('POST /pause', {
    prepare() {
      pause().begin();
      return Promise.resolve();
    },
    undo: (_, c, e) => (isFull(e) ? pause().hold(c.deviceId) : pause().after()),
    // What was kept free for this is given up by now.
    again: (e) => (isFull(e) ? Promise.resolve() : null),
    unstored: () => (pause().isHeld ? { status: 200, response: { paused: true } } : null),
    handle(t, _q, c) {
      pause().write(t, true, c.deviceId);
      return { status: 200, response: { paused: true } };
    },
    after: () => pause().after(),
  });

  mount<RouteInput<SignedOperation>, { paused: boolean }>('POST /resume', {
    handle(t, _q, c) {
      pause().write(t, false, c.deviceId);
      return { status: 200, response: { paused: false } };
    },
    after: () => pause().after(),
  });
}
