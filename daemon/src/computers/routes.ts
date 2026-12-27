import type { ComputerInfo, ComputersAnswer, Operation } from '@xinu/proto';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import type { Computers } from './index.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const idOf = (q: RouteInput): string => q.params['id'] ?? '';

/** The list, and "Wake" and "Sleep". The picture and control of one go over its socket. */
export function mountComputers(computers: () => Computers): void {
  const one = (t: Pick<Tx, 'prepare'>, id: string, deviceId: string): ComputerInfo => {
    const view = computers().get(id).viewFor(t, deviceId);
    if (view === null) throw new Error('it was there a moment ago');
    return view;
  };
  mount<RouteInput, ComputersAnswer>('GET /computers', {
    handle: (t, _q, c) => ok({ computers: computers().list(t, c.deviceId) }),
  });
  mount<RouteInput<Operation>, { id: string }>('POST /computers/{id}/start', {
    prepare: (q) => computers().start(idOf(q)),
    handle: (_t, q) => ok({ id: idOf(q) }),
    present: (t, { id }, c) => ({ ...one(t, id, c.deviceId) }) as never,
  });
  mount<RouteInput<Operation>, { id: string }>('POST /computers/{id}/stop', {
    prepare: (q) => computers().stop(idOf(q)),
    handle: (_t, q) => ok({ id: idOf(q) }),
    present: (t, { id }, c) => ({ ...one(t, id, c.deviceId) }) as never,
  });
}
