import { BROKE, NOT_SENT, hasGoneOn, mayGoOn } from '../../engine/again.ts';
import type { RunIsOver } from '../../engine/registry.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run, TakenUp } from '../../engine/types.ts';
import { onQuestion, putQuestion } from '../../gateway/asked.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import { type TaskRun, reopen, taskRunsOf, writeNote } from '../pick/runs.ts';

// The buttons at the end of a run that did not do everything (rule 34). They stand on a question card, which every app
// draws, and no word of the owner is on it: what is missing stands in the message above it.

const GO_ON = 'Go on';
const WITHOUT = 'Without it';
const LEAVE = 'Leave it';

/** A model that turned the order down or broke off has a card of its own, which sends the same order again. */
const hasOwnCard = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards WHERE run_id = ? AND state = 'open'
         AND (kind = 'model_picker' OR (kind = 'notice' AND body ->> '$.code' = ?)) LIMIT 1`,
    )
    .get([runId, BROKE]) !== undefined;

/** `canLeaveOut`: a part was closed with a reason, and there is more to do beside it. */
export function offerToGoOn(
  t: Tx,
  run: Run,
  over: RunIsOver,
  { row, canLeaveOut }: { row: Pick<TaskRun, 'id' | 'runId'>; canLeaveOut: boolean },
): void {
  if (!mayGoOn(t, run, over.state) || hasOwnCard(t, run.id)) return;
  const card = putQuestion(t, {
    ...{ kind: TASK_END, asks: run.id, threadId: run.threadId, runId: run.id, labels: NONE },
    prompt: 'Not all of this was done. Shall I go on with it?',
    options: [GO_ON, ...(canLeaveOut ? [WITHOUT] : []), LEAVE],
  });
  writeNote(t, row, { card });
}

const TASK_END = 'task_end';
/** In `wire`. It is over when the talk has gone on. */
export function onTaskEnd(): void {
  onQuestion(TASK_END, {
    tells: true,
    over: (r, { cardId, runId }) =>
      rowOf(r, cardId) !== null && runId !== null && !hasGoneOn(r, readRun(r, runId))
        ? null
        : NOT_SENT.gone_on.trim(),
  });
}

/** The row at whose end a card was shown, while the card has not been dealt with. */
function rowOf(r: Reader, cardId: string): Pick<TaskRun, 'id' | 'runId'> | null {
  const x = r.prepare("SELECT id, run_id FROM task_runs WHERE plan ->> '$.card' = ?").get([cardId]);
  return x === undefined ? null : { id: String(x['id']), runId: String(x['run_id']) };
}

/** The owner has dealt with a card. Whatever is not one of these, or was dealt with before, is passed over. */
export function answeredEnd(t: Tx, cardId: string, goOn: (t: Tx, runId: string) => TakenUp): void {
  const row = rowOf(t, cardId);
  if (row === null) return;
  const card = t
    .prepare(
      `SELECT c.state, c.run_id, c.thread_id, c.body ->> '$.answer' AS answer, d.is_owners FROM cards c
         LEFT JOIN devices d ON d.id = c.resolved_by WHERE c.id = ?`,
    )
    .get([cardId]);
  // The answer of a device in question waits, as what it says does (R-541).
  if (card === undefined || card['state'] === 'open' || card['is_owners'] === 0) return;
  writeNote(t, row, { card: undefined });
  const { answer } = card;
  if (card['state'] !== 'resolved' || (answer !== GO_ON && answer !== WITHOUT)) return;
  const runId = String(card['run_id']);
  const order = goOn(t, runId);
  if ('runId' in order) {
    for (const x of taskRunsOf(t, runId)) reopen(t, x, answer === GO_ON);
    return;
  }
  t.putMessage({
    ...{ role: 'system', source: 'system', origin: 'system', threadId: String(card['thread_id']), runId },
    blocks: [{ type: 'text', text: NOT_SENT[order.not].trim() }],
  });
}
/** Cards that were dealt with while nobody listened. */
export const answeredEnds = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT c.id FROM task_runs x JOIN cards c ON c.id = x.plan ->> '$.card' WHERE c.state <> 'open'
       ORDER BY x.rowid`,
    )
    .all()
    .map((x) => String(x['id']));

/** The owner did not mean what this run did, so nobody asks them to go on with it. */
export function withdrawEnd(t: Tx, runId: string): void {
  const open = t
    .prepare(
      `SELECT c.id FROM cards c JOIN task_runs x ON x.plan ->> '$.card' = c.id
       WHERE x.run_id = ? AND c.kind = 'question' AND c.state = 'open'`,
    )
    .all([runId]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}

/** The talk has gone on: a button on what was before it would do nothing. */
export function closeOldEnds(t: Tx, threadId: string): void {
  const open = t
    .prepare(
      `SELECT c.id, c.run_id FROM cards c JOIN task_runs x ON x.plan ->> '$.card' = c.id
       WHERE c.thread_id = ? AND c.kind = 'question' AND c.state = 'open'`,
    )
    .all([threadId]);
  for (const { id, run_id: runId } of open)
    if (hasGoneOn(t, readRun(t, String(runId)))) t.updateCard(String(id), { state: 'superseded' });
}
