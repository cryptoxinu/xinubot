import type { JsonObject } from '@xinu/proto';
import type { ProposalApplier, ProposalDraft, Proposals } from '../bots/proposals.ts';
import { XinuError } from '../errors.ts';
import { NONE } from '../tools/labels.ts';
import type { Tx } from '../store/index.ts';
import type { Ledger } from './ledger.ts';
import { spokenToOwner } from './predicates.ts';
import { putProposal } from './wanted.ts';
import type { HybridRetriever } from './retrieve/retriever.ts';
import type { Fact, NewFact, Reader, SpaceContext } from './types.ts';

/** A bot asks that something be forgotten: only what it may read, and nothing goes before the owner says so. */
export function forgetDraft(
  t: Tx,
  retriever: Pick<HybridRetriever, 'itemsOf'>,
  ctx: SpaceContext,
  refs: readonly string[],
  reason: string,
): Pick<ProposalDraft, 'kind' | 'target' | 'diff' | 'change' | 'same' | 'oneLine'> {
  const all = [...new Set(refs)].sort();
  const items = retriever.itemsOf(t, { ctx }, all);
  const lines = all.map((ref) => {
    const i = items.find((x) => x.ref === ref);
    if (i === undefined) throw new XinuError('not_found', 'no such item', { ref });
    return `- ${i.subject === undefined ? '' : `${i.subject}, ${spokenToOwner(i.predicate ?? '')}: `}${i.value}`;
  });
  return {
    ...{ kind: 'fact', target: JSON.stringify({ forget: all }), diff: `${lines.join('\n')}\n` },
    ...{ change: { forget: all, reason }, same: { forget: all }, oneLine: `Forget this? ${reason}` },
  };
}

/** Whether the card of a proposal shows this fact as the one that it stands against, or one that said the same. */
function isShown(r: Reader, ledger: Ledger, contradicts: string | undefined, against: Fact): boolean {
  const shown = contradicts === undefined ? null : ledger.read(r, contradicts);
  return shown !== null && (shown.id === against.id || ledger.same(r, shown.value, against.value));
}

/**
 * The proposal that says today what this one said: itself, or, when another fact is in force by now than the one on its
 * card, a new one with a card wherever the old one had one open. `scope`: where the owner wants it, if they said so. The
 * new one is for that place.
 */
export function upToDate(
  t: Tx,
  o: { ledger: Ledger; proposals: () => Pick<Proposals, 'renew'> },
  id: string,
  scope?: string,
): string {
  const p = t
    .prepare("SELECT change, contradicts FROM proposals WHERE id = ? AND kind = 'fact' AND state = 'open'")
    .get([id]);
  const change = p === undefined ? null : (JSON.parse(String(p['change'])) as NewFact | { forget: string[] });
  if (change === null || 'forget' in change) return id;
  const placed = { ...change, ...placeFor(change, scope) };
  const against = o.ledger.against(t, placed);
  const contradicts = typeof p?.['contradicts'] === 'string' ? p['contradicts'] : undefined;
  if (against === null || isShown(t, o.ledger, contradicts, against)) return id;
  const cards = t
    .prepare(
      `SELECT DISTINCT thread_id, run_id FROM cards WHERE kind = 'proposal' AND state = 'open'
         AND json_extract(body, '$.proposalId') = ?`,
    )
    .all([id]);
  const next = o.proposals().renew(t, id, against.id, placed as unknown as JsonObject);
  for (const c of cards) {
    const runId = c['run_id'];
    putProposal(t, next, {
      threadId: String(c['thread_id']),
      ...(typeof runId === 'string' ? { runId } : {}),
    });
  }
  return next;
}

/**
 * A fact that waited is taken. What the owner writes in its place is the owner's word. One that stands against a fact in
 * force changes nothing until the owner has seen both and says "replace"; then it is the owner's word as well (rule 20).
 * They have seen the fact on the card. When another holds by now, `outOfDate` is told and gives them the new pair.
 */
export const applierOfFacts = (
  ledger: Ledger,
  now: () => number,
  forget: (t: Tx, refs: readonly string[], reason: string) => void,
  outOfDate: (proposalId: string, scope: string | undefined) => void,
): ProposalApplier => ({
  kind: 'fact',
  apply(t, p, o) {
    const gone = p.change as { forget?: string[]; reason?: string };
    if (gone.forget !== undefined) {
      if (o.editedText !== undefined || o.scope !== undefined)
        throw new XinuError('invalid_argument', 'this is forgotten as it is, or not at all');
      forget(t, gone.forget, gone.reason ?? '');
      return {};
    }
    const said = p.change as unknown as NewFact;
    const edited = o.editedText?.trim();
    const { runId, ...rest } = said;
    void runId;
    const fact: NewFact = {
      ...{ ...rest, ...placeFor(said, o.scope), source: p.id },
      ...(edited === undefined ? {} : { value: edited, origin: 'owner', labels: NONE, validFrom: now() }),
    };
    const against = ledger.against(t, fact);
    if (against === null) {
      ledger.write(t, fact.origin === 'owner' ? fact : { ...fact, direct: true });
      return {};
    }
    const isKnown = isShown(t, ledger, p.contradicts, against);
    if (!isKnown) outOfDate(p.id, o.scope);
    if (o.confirmReplace !== true || !isKnown)
      throw new XinuError('conflict', 'this stands against what is known', {
        ...{ reason: 'contradicts', factId: against.id, known: against.value, proposed: fact.value },
      } satisfies JsonObject);
    // In the place of the one that it replaces, wherever that stands.
    const { scope, space } = against.scope === 'owner' && fact.sensitive ? fact : against;
    ledger.write(t, { ...fact, scope, space, origin: 'owner', validFrom: now(), instead: against.id });
    return {};
  },
});

/** Another place that the owner chose for it: never another space. */
function placeFor(f: NewFact, scope: string | undefined): Pick<NewFact, 'scope' | 'space'> {
  if (scope === undefined || scope === f.scope) return { scope: f.scope, space: f.space };
  if (scope === 'owner' && !f.sensitive) return { scope, space: null };
  if (f.space !== null && scope === `space:${f.space}`) return { scope, space: f.space };
  throw new XinuError('invalid_argument', 'it cannot be put there', { field: 'scope' });
}
