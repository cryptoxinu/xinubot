import type { Operation, SignedOperation } from '@xinu/proto';
import type { EngineControl } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Parts } from '../parts.ts';

/** The first level of the kill switch (rule 23). The engine keeps the state and tells the clients. */
export function mountSystem(p: Parts): void {
  const engine = (): EngineControl => p.host().port('engine');

  mount<RouteInput<Operation>, { paused: boolean }>('POST /pause', {
    prepare: (_, c) => engine().pause(c.deviceId),
    handle: () => ({ status: 200, response: { paused: true } }),
  });

  mount<RouteInput<SignedOperation>, { paused: boolean }>('POST /resume', {
    prepare: (_, c) => engine().resume(c.deviceId),
    handle: () => ({ status: 200, response: { paused: false } }),
  });
}
