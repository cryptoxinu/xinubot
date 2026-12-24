import type {
  Json,
  ProposalResolveAnswer,
  ProposalResolveRequest,
  ProposalsPage,
  ProposalsQuery,
} from '@xinu/proto';
import * as valid from '@xinu/proto/validators';
import type { ProposalQueue, Resolve } from '../../bots/proposals.ts';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { onCardAnswer } from '../mount.ts';
import { Visibility, hidden } from '../private.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The queue of what waits for the owner's yes, answered here or on the card of one proposal. */
export function mountProposals(o: { queue: ProposalQueue }): void {
  mount<RouteInput<unknown, ProposalsQuery>, ProposalsPage>('GET /proposals', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      return ok(o.queue.page(t, query, (p) => seen.object({ proposal: p as unknown as Json })));
    },
  });

  function resolve(t: Tx, id: string, q: Resolve, c: CallContext): ProposalResolveAnswer {
    if (!new Visibility(t, c.deviceId).shows('proposalId', id)) hidden('proposal');
    return o.queue.resolve(t, id, q, c);
  }
  mount<RouteInput<ProposalResolveRequest>, ProposalResolveAnswer>('POST /proposals/{id}/resolve', {
    handle(t, { params, body }, c) {
      const { clientOpId, ...q } = body;
      void clientOpId;
      return ok(resolve(t, params['id'] ?? '', q, c));
    },
  });

  // `{ decision, … }` as on the route. What needs a signature takes the route, which has a place for one.
  onCardAnswer('proposal', (t, card, answer, c) => {
    const q: unknown = typeof answer === 'object' ? { ...answer, clientOpId: 'card' } : null;
    if (card.kind !== 'proposal' || !valid.validateProposalResolveRequest(q))
      throw new XinuError('invalid_argument', 'the answer does not fit the card');
    const { clientOpId, authority, ...rest } = q;
    void clientOpId;
    if (authority !== undefined)
      throw new XinuError('invalid_argument', 'a signed answer goes to the proposal itself');
    resolve(t, card.body.proposalId, rest, c);
    // The queue has settled the card with it.
    return 'stays';
  });
}
