import type { ReadyAnswer, ReadyDone, ReadyQuery, ReadyRequest } from '@xinu/proto';
import { ownerActed } from '../../gateway/owner-act.ts';
import { Visibility } from '../../gateway/private.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { NONE } from '../../tools/labels.ts';
import { isShown } from '../routes.ts';
import type { Asked } from '../versions.ts';
import type { Ready, ReadyParts } from './ready.ts';

/** The list of what is ready, and what the owner does with one of it. Only what a model does needs their signature. */
export function mountReady(ready: Ready, o: Pick<ReadyParts, 'p'> & { pulse: () => void }): void {
  mount<RouteInput<null, ReadyQuery>, ReadyAnswer>('GET /automations/ready', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      return { status: 200, response: ready.list(t, query.bot, (s) => isShown(seen, s)) };
    },
  });

  mount<RouteInput<ReadyRequest>, ReadyDone>('POST /automations/ready/{id}', {
    // To show what it would do keeps nothing, so it is done before the transaction.
    prepare: async ({ params, body }) =>
      body.act === 'try' ? ready.show(params['id'] ?? '', body) : undefined,
    handle(t, { params, body }, { deviceId }, shown) {
      if (body.act === 'try') return { status: 200, response: shown as ReadyDone };
      const from: Asked = {
        ...{ bot: body.bot, by: 'owner', provenance: 'user', labels: NONE, given: [], deviceId },
      };
      const seen = new Visibility(t, deviceId);
      const response = ready.switchOn(t, params['id'] ?? '', body, from, (s) => isShown(seen, s));
      ownerActed(t, deviceId, o.p.clock.now());
      return { status: 200, response };
    },
    after: ({ line }) => {
      if (line !== undefined) o.pulse();
    },
  });
}
