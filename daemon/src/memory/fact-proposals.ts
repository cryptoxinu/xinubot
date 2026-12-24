import type { JsonObject } from '@xinu/proto';
import type { ProposalApplier } from '../bots/proposals.ts';
import { XinuError } from '../errors.ts';
import { NONE } from '../tools/labels.ts';
import type { Ledger } from './ledger.ts';
import type { NewFact } from './types.ts';

/**
 * A fact that waited is taken. What the owner writes in its place is the owner's word. One that stands against a fact in
 * force changes nothing until the owner has seen both and says "replace"; then it is the owner's word as well (rule 20).
 */
export const applierOfFacts = (ledger: Ledger, now: () => number): ProposalApplier => ({
  kind: 'fact',
  apply(t, p, o) {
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
    if (o.confirmReplace !== true)
      throw new XinuError('conflict', 'this stands against what is known', {
        ...{ reason: 'contradicts', factId: against.id, known: against.value, proposed: fact.value },
      } satisfies JsonObject);
    // In the place of the one that it replaces, wherever that stands.
    const { scope, space } = against.scope === 'owner' && fact.sensitive ? fact : against;
    ledger.write(t, { ...fact, scope, space, origin: 'owner', validFrom: now() });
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
