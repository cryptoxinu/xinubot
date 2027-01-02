import type { Labels } from '@xinu/proto';
import { orderRun } from '../engine/again.ts';
import { inQuestion } from '../engine/in-question.ts';
import { type Reader, findRun, isOwnersTurn } from '../engine/rows.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { labelsOf } from '../model-control/check.ts';
import type { ModelRef } from '../models/types.ts';
import {
  type Entry,
  type Part,
  inWords,
  isText,
  labelsOf as labelsIn,
  labelsOfParts,
} from '../runtime/history.ts';
import { askedOf, entriesFromRows } from '../runtime/input.ts';
import type { AnsweredBy } from '../store/messages.ts';
import { unionLabels } from '../store/tx.ts';
import { ofHealthRun } from '../tools/labels.ts';

/** What a second opinion is about: one question of the owner, and the answer that it had. */
export interface Subject {
  runId: string;
  bot: string;
  space: string;
  threadId: string;
  first: { ref: ModelRef; name: string };
  /** The words of the question. What another hand wrote stands in the frame that says so. */
  question: string;
  answer: string;
  /** What was said just before, oldest first. */
  before: string;
  /** Files of the question. The second model does not see them. */
  files: number;
  labels: Labels;
}

const MOST = { question: 24_000, answer: 12_000, earlier: 2_000, messages: 6 } as const;

const ends = (text: string, most: number): string =>
  text.length <= most
    ? text
    : `${text.slice(0, Math.floor(most * 0.7))}\n[… a part is left out …]\n${text.slice(-Math.floor(most * 0.3))}`;

/** Where the talk begins for its bot: nothing from before a new start is sent to anybody. */
export const beginsAt = (r: Reader, threadId: string): number =>
  Number(
    r.prepare('SELECT ifnull(max(from_seq), 0) AS n FROM sessions WHERE thread_id = ?').get([threadId])?.[
      'n'
    ] ?? 0,
  );

/** The run that gave the last answer of the talk. Null: no model has answered here since its last new start. */
export function lastAnswered(r: Reader, threadId: string): string | null {
  const row = r
    .prepare(
      `SELECT m.run_id FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id')
       WHERE e.thread_id = ? AND e.type = 'message.created' AND e.seq > ? AND m.role = 'bot'
         AND m.answered_by IS NOT NULL AND m.run_id IS NOT NULL AND m.id NOT IN (${HIDDEN})
       ORDER BY e.seq DESC LIMIT 1`,
    )
    .get([threadId, beginsAt(r, threadId)]);
  return row === undefined ? null : String(row['run_id']);
}

const words = (parts: readonly Part[], most: number): string =>
  parts
    .filter((p) => p.kind !== 'file')
    .map((p) => inWords(p, (s) => ends(s, most)))
    .flatMap((b) => (isText(b) ? [b.text] : []))
    .join('\n')
    .trim();
const filesIn = (parts: readonly Part[]): number =>
  parts.filter((p) => p.kind === 'file' && isText(p.block)).length;

const said = (e: Entry): string => {
  const text = words(e.parts, MOST.earlier);
  return text === '' ? '' : `${e.role === 'assistant' ? 'The assistant' : 'The owner'}:\n${text}`;
};

/** Reads it afresh each time, so that what was forgotten or marked meanwhile counts. A sentence: why there is none. */
export function subjectOf(r: Reader, runId: string): Subject | string {
  const run = findRun(r, runId);
  if (run === null || !isOwnersTurn(run))
    return 'The last answer here is not one to a question of yours, so there is nothing to ask another model.';
  if (inQuestion(r, runId))
    return 'Something in this talk came from a device that is not known as yours, so nobody else was asked.';
  const { bot, space, threadId } = run;
  const after = beginsAt(r, threadId);
  const at = askedAt(r, runId);
  if (at <= after) return 'The question was before a new start, so nobody else was asked.';
  const parts = askedOf(r, runId).flat();
  const answers = r
    .prepare(
      `SELECT m.id, m.blocks, m.answered_by FROM messages m
       WHERE m.run_id = ? AND m.role = 'bot' AND m.id NOT IN (${HIDDEN}) ORDER BY m.n`,
    )
    .all([runId]);
  const texts = answers.flatMap((m) =>
    (JSON.parse(String(m['blocks'])) as { type: string; text?: string }[]).flatMap((b) =>
      b.type === 'text' && b.text !== undefined ? [b.text] : [],
    ),
  );
  const cards = r
    .prepare(
      `SELECT fallback FROM cards WHERE run_id = ? AND kind IN ('view', 'text') AND created_by = 'bot'
         AND fallback IS NOT NULL ORDER BY rowid`,
    )
    .all([runId])
    .map((c) => String(c['fallback']));
  const by = answers.findLast((m) => m['answered_by'] !== null)?.['answered_by'];
  const question = words(parts, MOST.question);
  const answer = ends([...texts, ...cards].join('\n\n').trim(), MOST.answer);
  if (question === '' || answer === '' || by === undefined || isForgotten(r, runId))
    return 'There is no answer here yet that another model could look at.';
  const { provider, model, profile, name } = JSON.parse(String(by)) as AnsweredBy;
  const earlier = entriesFromRows(r, {
    ...{ threadId, after, upTo: at - 1, about: labelsOf(r, threadId) },
    forked: { most: MOST.messages },
  });
  return {
    ...{ runId, bot, space, threadId, question, answer, files: filesIn(parts) },
    first: { ref: { provider, model, ...(profile === undefined ? {} : { profile }) }, name },
    before: earlier
      .map(said)
      .filter((t) => t !== '')
      .join('\n\n'),
    labels: [labelsOf(r, threadId), ofHealthRun(r, runId), labelsOfParts(parts), labelsIn(earlier)].reduce(
      unionLabels,
    ),
  };
}

/** The event with which the question began. */
const askedAt = (r: Reader, runId: string): number =>
  Number(
    r
      .prepare(
        `SELECT min(e.seq) AS seq FROM messages m JOIN events e
           ON e.thread_id = m.thread_id AND e.type = 'message.created' AND json_extract(e.payload, '$.message.id') = m.id
         WHERE m.run_id = ${orderRun('?')} AND m.role = 'owner'`,
      )
      .get([runId])?.['seq'] ?? 0,
  );
const isForgotten = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages WHERE run_id = ${orderRun('?')} AND role = 'owner' AND id IN (${HIDDEN}) LIMIT 1`,
    )
    .get([runId]) !== undefined;
