import type { Operation, SignedOperation } from '@xinu/proto';
import type { PauseSwitch } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { isPaused } from '../meta.ts';
import type { Parts } from '../parts.ts';

/**
 * The first level of the kill switch (rule 23). The switch is written with the stored answer, so that a failure leaves
 * neither, and what the engine keeps in memory changes around that commit: up before a pause, down after a resume.
 */
export function mountSystem(p: Parts): void {
  const h = p.host;
  const pause = (): PauseSwitch => h().port('pauseSwitch');

  mount<RouteInput<Operation>, { paused: boolean }>('POST /pause', {
    prepare() {
      pause().begin();
      return Promise.resolve();
    },
    undo: () => pause().after(h().store.readTx(isPaused)),
    handle(t, _q, c) {
      pause().write(t, true, c.deviceId);
      return { status: 200, response: { paused: true } };
    },
    after: () => pause().after(true),
  });

  mount<RouteInput<SignedOperation>, { paused: boolean }>('POST /resume', {
    handle(t, _q, c) {
      pause().write(t, false, c.deviceId);
      return { status: 200, response: { paused: false } };
    },
    after: () => pause().after(false),
  });
}
