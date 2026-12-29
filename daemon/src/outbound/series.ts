import type { SendTarget } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { ActionStates } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { type Member, seriesOf } from '../policy/series.ts';
import type { Tx } from '../store/index.ts';
import type { Drafts } from '../voices/drafts.ts';
import type { Draft } from '../voices/types.ts';
import { without } from '../voices/without.ts';
import { waysOf } from './senders.ts';

/** A line of dashes alone parts one post from the next, at the beginning and the end too. Nothing else does. */
const BREAK = /(?:^|\r?\n)[ \t]*-{3,}[ \t]*(?=\r?\n|$)/;
export const partsIn = (text: string): string[] =>
  text
    .split(BREAK)
    .map((p) => p.trim())
    .filter((p) => p !== '');
const joined = (parts: readonly string[]): string => parts.join('\n\n---\n\n');

export interface Part {
  target: SendTarget;
  text: string;
}
/** What a draft goes out as: one message, or on a channel that knows a series one for each part of its text. */
export function partsOf(kind: string, target: SendTarget, text: string): Part[] {
  const series = waysOf(kind)?.series;
  const texts = series === undefined ? [] : partsIn(text);
  const next = series?.next(target) ?? null;
  if (next === null || texts.length < 2) return [{ target, text }];
  return texts.map((one, n) => ({ target: n === 0 ? target : next, text: one }));
}
/** The target of one that follows another. The id at the service does not exist yet when it is signed. */
export const after = (target: SendTarget, actionId: string): SendTarget =>
  ({ ...target, follows: actionId }) as SendTarget;

export interface SeriesParts {
  drafts: () => Drafts;
  states: () => ActionStates;
}

/** Nothing after this one goes out by itself any more. */
export function endFollowers(
  t: Tx,
  o: Pick<SeriesParts, 'states'>,
  members: readonly Member[],
  from: number,
): void {
  for (const { actionId } of members.slice(from)) {
    const state = t.prepare('SELECT state FROM actions WHERE id = ?').get([actionId])?.['state'];
    if (state === 'proposed' || state === 'approved') o.states().supersede(t, actionId, 'series_stopped');
  }
}
/** Whether a part of this draft stands or is on its way already, so that it cannot be changed as a whole. */
export const hasBegun = (r: Reader, actionId: string): boolean =>
  (seriesOf(r, actionId).find((m) => m.actionId === actionId)?.n ?? 0) > 0;

/**
 * Puts what has not gone from `from` on upon a card of its own, and leaves on this one what stands or is in doubt. So a
 * draft that opens again never holds a post that is there already. `why` is told on the new card.
 */
export function restOnNewCard(
  t: Tx,
  o: SeriesParts,
  q: { d: Draft; kind: string; members: readonly Member[]; from: number; stands: number; why: string },
): Draft {
  const { d, kind, members, from, why } = q;
  const drafts = o.drafts();
  const texts = partsIn(drafts.textOf(t, d));
  const series = waysOf(kind)?.series;
  if (series === undefined || texts.length !== members.length)
    throw new XinuError('conflict', 'the card shows another series than was approved');
  const left = texts.slice(from);
  if (left.length === 0) return d;
  const labels = drafts.labelsOf(t, d);
  const intent = t.prepare('SELECT intent_id FROM actions WHERE id = ?').get([members[from]?.actionId ?? '']);
  const target = series.goesOn(
    t,
    d.target as unknown as SendTarget,
    members.slice(0, q.stands).map((m) => m.actionId),
  );
  const { threadId, runId, bot, space, channel, accountId, withSignature, language, claims } = d;
  // A continuation answers the last post that stands. Without its id the rest starts a new series.
  const reply = target.channel === 'x' ? target.replyTo : undefined;
  const previous = texts[q.stands - 1];
  // The original draft keeps the restore history for all parts. A second copy would warn twice.
  const context = without(d.context, 'canSend', 'thread', 'conversation', 'shown', 'was');
  const about =
    reply === undefined || previous === undefined
      ? {}
      : {
          thread: { channel, account: accountId, postId: reply.postId },
          conversation: `post:${reply.postId}`,
          shown: { answers: { ...reply, text: previous } },
        };
  drafts.add(t, {
    ...{ threadId, runId, bot, space, channel, accountId, withSignature, language, claims },
    ...{ voice: d.voice, voiceVersion: d.voiceVersion, voiceReason: d.voiceReason },
    ...{ threadAudience: d.threadAudience, exemplarIds: d.exemplarIds, model: d.model },
    ...{ modelRevision: d.modelRevision, lintVersion: d.lintVersion, lint: d.lint },
    newestMessageId: reply?.postId ?? null,
    intentId: String(intent?.['intent_id'] ?? d.intentId),
    target: target as unknown as Draft['target'],
    // Made by no step of a run, and once for each place at which a series can end.
    stepId: `${d.id}:rest:${from}`,
    ...{ text: joined(left), labels },
    context: { ...context, ...about, notSent: why },
  });
  if (from === 0) return d;
  return drafts.save(t, { ...d, rev: d.rev + 1 }, { text: joined(texts.slice(0, from)) }).d;
}
