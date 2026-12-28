import type { Json, SignedOperation } from '@xinu/proto';
import { type RouteInput, mount } from '../routes.ts';
import type { Calls } from './service.ts';

/** One signature for one call. The body is the sheet of the card, unchanged. */
export function mountCalls(calls: Calls): void {
  mount<RouteInput<SignedOperation>, Json>('POST /calls/{id}/sign', {
    prepare: ({ params }, c) => calls.hold(params['id'] ?? '', c),
    undo: (held) => {
      if (typeof held === 'string') calls.release(held);
    },
    handle(t, { params, body }, c, held) {
      const o = { authority: body.authority, reservationId: String(held) };
      const { id, state } = calls.sign(t, params['id'] ?? '', o, c);
      return { status: 200, response: { callId: id, state } };
    },
  });
}
