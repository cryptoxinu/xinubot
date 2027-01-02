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
import { countsLater } from '../../policy/host-rules.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { FileWords, SealedFile } from '../../bots/file-words.ts';
import { sealed } from './bots.ts';
import { onCardAnswer } from '../mount.ts';
import { Visibility, hidden } from '../private.ts';

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The queue of what waits for the owner's yes, answered here or on the card of one proposal. */
export function mountProposals(o: {
  store: () => Store;
  queue: ProposalQueue;
  words: () => FileWords | null;
  /** Asks Xinu Host, which the rights that were signed with a proposal wait for. */
  heard: () => Promise<void>;
}): void {
  mount<RouteInput<unknown, ProposalsQuery>, ProposalsPage>('GET /proposals', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      return ok(o.queue.page(t, query, (p) => seen.object({ proposal: p as unknown as Json }), seen.all));
    },
  });

  /** The owner's own words in the place of the proposed ones go through the vault's intake, as any that they write. */
  async function edited(id: string, q: Resolve, c: CallContext): Promise<SealedFile | undefined> {
    const { decision, editedText: text } = q;
    if (decision !== 'accept' || text === undefined) return undefined;
    const path = o.store().readTx((r) => {
      if (!new Visibility(r, c.deviceId).shows('proposalId', id)) hidden('proposal');
      return o.queue.find(r, id)?.target ?? '';
    });
    return sealed(o, { path, text });
  }
  function resolve(
    t: Tx,
    id: string,
    q: Resolve,
    c: CallContext,
    file: SealedFile | undefined,
  ): ProposalResolveAnswer {
    if (!new Visibility(t, c.deviceId).shows('proposalId', id)) hidden('proposal');
    o.words()?.write(t, file);
    return o.queue.resolve(t, id, file === undefined ? q : { ...q, editedText: file.text }, c);
  }
  mount<RouteInput<ProposalResolveRequest>, ProposalResolveAnswer>('POST /proposals/{id}/resolve', {
    prepare: ({ params, body }, c) => edited(params['id'] ?? '', body, c),
    undo: (prepared) => o.words()?.undo(prepared as SealedFile | undefined),
    handle(t, { params, body }, c, prepared) {
      const { clientOpId, ...q } = body;
      void clientOpId;
      const file = prepared as SealedFile | undefined;
      return { ...ok(resolve(t, params['id'] ?? '', q, c, file)), blind: file?.holds === true };
    },
    async after({ proposal }) {
      if (o.store().readTx((r) => countsLater(r, proposal.id))) await o.heard();
    },
    present: (t, r) =>
      ({ ...r, ...(countsLater(t, r.proposal.id) ? { countsLater: true } : {}) }) as unknown as Json,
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
    if (rest.editedText !== undefined)
      throw new XinuError('invalid_argument', 'a changed text goes to the proposal itself', {
        ...{ field: 'editedText', route: 'POST /proposals/{id}/resolve' },
      });
    resolve(t, card.body.proposalId, rest, c, undefined);
    // The queue has settled the card with it.
    return 'stays';
  });
}
