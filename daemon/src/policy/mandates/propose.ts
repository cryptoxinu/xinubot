import type { GrantSwitch, Labels, MandateDraft, TermDraft } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { draftsWhere } from './drafts.ts';
import type { Want } from './draw.ts';
import type { MandateParts } from './parts.ts';
import { draw } from './stage.ts';

export interface Proposer {
  bot: string;
  runId: string;
  threadId: string;
  labels: Labels;
  /** Where the wish came from, in words that code writes. */
  source: string;
}

/**
 * A wish of a bot: a sheet on a card in the talk where it came up, and nothing more until the owner signs it. The same wish
 * is there once, and one that the owner did not want is not asked for again by the same run (rule 18).
 */
export function propose(
  p: MandateParts,
  t: Tx,
  draft: MandateDraft,
  from: Proposer,
): { pendingId: string; cardId: string } {
  if (draft.pendingId !== undefined || draft.everyday === true)
    throw new XinuError('invalid_argument', 'a bot proposes a mandate for one piece of work');
  const want = asked(draft);
  const mine = draftsWhere(t, "bot = ? AND space = ? AND why IN ('new', 'more') AND run_id IS NOT NULL", [
    ...[draft.bot, draft.space],
  ]);
  const same = mine.filter((d) => sameJson(d.want, want));
  const open = same.find((d) => d.state === 'open' && d.cardId !== undefined);
  if (open?.cardId !== undefined) return { pendingId: open.id, cardId: open.cardId };
  if (same.some((d) => d.state === 'rejected' && d.runId === from.runId))
    throw new XinuError('conflict', 'the owner did not want this', { reason: 'rejected_before' });
  const [pendingId, cardId] = [p.newId('prp'), p.newId('crd')];
  const { offer } = draw(p, t, {
    ...{ id: pendingId, want, why: want.mandateId === undefined ? 'new' : 'more', labels: from.labels },
    ...{ bot: want.bot, space: want.space, untrusted: from.labels.untrusted, source: from.source },
    ...{ runId: from.runId, cardId },
  });
  t.putCard({
    ...{ id: cardId, kind: 'mandate', threadId: from.threadId, runId: from.runId, createdBy: 'engine' },
    ...{ labels: from.labels, body: { offers: [offer] } },
  });
  return { pendingId, cardId };
}

/**
 * What holds while outside content is there begins turned off, except for a term whose work is to answer such content,
 * and telling something private always does (R-156, point 3). The owner may turn either on.
 */
function asked(draft: MandateDraft): Want {
  const switches = new Set<GrantSwitch>();
  const add = (draft.add ?? []).map((x): TermDraft => {
    const { coversTainted = false, coversDisclosure = false, ...rest } = x;
    const answers = coversTainted && x.subject.kind === 'wrote_first';
    if (coversTainted && !answers) switches.add('tainted');
    if (coversDisclosure) switches.add('disclosure');
    return { ...rest, ...(answers ? { coversTainted: true } : {}) };
  });
  return {
    ...draft,
    ...(draft.add === undefined ? {} : { add }),
    ...(draft.purpose === undefined ? {} : { purposeBy: 'bot' as const }),
    ...(switches.size === 0 ? {} : { switches: [...switches].sort() }),
  };
}
