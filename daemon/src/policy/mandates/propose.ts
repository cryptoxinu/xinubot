import type { GrantSwitch, Labels, MandateDraft, TermDraft } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { inQuestion } from '../../engine/in-question.ts';
import { findRun } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { omit, sameJson } from '../case.ts';
import { forDraft, forRun } from './audience.ts';
import { type Draft, draftsWhere } from './drafts.ts';
import type { Want } from './draw.ts';
import { ownWant } from './own.ts';
import type { MandateParts } from './parts.ts';
import { draw, groupsNamed } from './stage.ts';

export interface Proposer {
  bot: string;
  runId: string;
  threadId: string;
  labels: Labels;
  /** Where the wish came from, in words that code writes. */
  source: string;
  /**
   * Set by code alone, for a sheet whose one work is to answer a conversation (R-731): then what others write there is what
   * its term is for, as with people who write first, and the sheet is not offered with that turned off.
   */
  answers?: true;
}

/** How long a "Not now" holds for the bot in this space, unless the owner speaks before (rule 18). */
const REFUSED_MS = 7 * 24 * 60 * 60_000;

/**
 * A wish of a bot: a sheet on a card in the talk where it came up, and nothing more until the owner signs it. The same wish
 * is there once for each audience, whatever end it names, and after a "Not now" the bot asks for nothing here for a while
 * (rule 18).
 */
export function propose(
  p: MandateParts,
  t: Tx,
  draft: MandateDraft,
  from: Proposer,
): { pendingId: string; cardId: string } {
  if (draft.pendingId !== undefined || draft.everyday === true)
    throw new XinuError('invalid_argument', 'a bot proposes a mandate for one piece of work');
  const now = p.clock.now();
  const want = ownWant(t, groupsNamed(t, asked(draft, from.answers === true)), {
    ...{ runId: from.runId, untrusted: from.labels.untrusted, now },
  });
  const mine = draftsWhere(t, "bot = ? AND space = ? AND why IN ('new', 'more') AND run_id IS NOT NULL", [
    ...[draft.bot, draft.space],
  ]);
  const whose = forRun(t, from.runId);
  const open = mine.find(
    (d) => d.state === 'open' && d.cardId !== undefined && isSame(d.want, want) && forDraft(t, d) === whose,
  );
  if (open?.cardId !== undefined) return { pendingId: open.id, cardId: open.cardId };
  if (isRefused(p, t, mine, from.runId))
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

/** Its end is worked out from the moment of asking, so it says nothing of what is wished for. */
const isSame = (a: Want, b: Want): boolean => sameJson(omit(a, 'notAfter'), omit(b, 'notAfter'));

function isRefused(p: MandateParts, t: Tx, mine: readonly Draft[], runId: string): boolean {
  const last = Math.max(0, ...mine.flatMap((d) => (d.state === 'rejected' ? (d.decidedAt ?? 0) : [])));
  if (last === 0 || p.clock.now() - last >= REFUSED_MS) return false;
  const run = findRun(t, runId);
  // What a device says that the owner has not called theirs does not take back their "Not now".
  if (run?.attended !== true || inQuestion(t, runId)) return true;
  const spoke = t
    .prepare("SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner' AND created_at > ? LIMIT 1")
    .get([runId, last]);
  return run.createdAt <= last && spoke === undefined;
}

/**
 * What holds while outside content is there begins turned off, except for a term whose work is to answer such content,
 * and telling something private always does (R-156, point 3). The owner may turn either on.
 */
function asked(draft: MandateDraft, isToAnswer: boolean): Want {
  const switches = new Set<GrantSwitch>();
  const add = (draft.add ?? []).map((x): TermDraft => {
    const { coversTainted = false, coversDisclosure = false, ...rest } = x;
    const isForThem = x.subject.kind === 'wrote_first' || (isToAnswer && x.subject.kind === 'conversation');
    const answers = coversTainted && isForThem;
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
