import type { CardRecord } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { linkHooks } from './registry.ts';
import { runsWhere } from './rows.ts';
import { moveRun, storedInputs, writeInputs } from './run-states.ts';
import type { Run } from './types.ts';

// While the news of a task is told, a word of the owner waits for the run after it. The thread says so and for what, and
// "Answer now" makes room. It is all in the rows, so a crash loses neither the card nor the tap on it.

/** The code of that notice. */
export const WORD_WAITS = 'word_waits';
const CARD = `SELECT id, state, body FROM cards WHERE kind = 'notice' AND run_id = ?
  AND json_extract(body, '$.code') = '${WORD_WAITS}' ORDER BY rowid DESC LIMIT 1`;

/** Shows a card for each word that waits, one for a run, and lets go what the owner does not want to wait for. */
export function lookAtWords(e: Engine): void {
  const { due, left } = e.store.readTx((r) => {
    const news = runsWhere(
      r,
      `link = 'report' AND state = 'running' AND thread_id IN (
         SELECT thread_id FROM messages WHERE role = 'owner' AND run_id IS NULL)`,
    ).map((run) => ({ run, card: r.prepare(CARD).get([run.id]) }));
    return {
      due: news.filter((n) => n.card === undefined).map((n) => n.run),
      left: news.filter((n) => n.card?.['state'] === 'resolved' && isPressed(n.card['body'])),
    };
  });
  for (const run of due) e.store.tx((t) => linkHooks()?.wordWaits(t, run));
  for (const { run } of left) e.workers.makeRoom(run.id);
}
/** The tap takes the button from the card; an "OK" leaves it there. */
const isPressed = (body: unknown): boolean =>
  (JSON.parse(String(body)) as { actions: unknown[] }).actions.length === 0;

/** Inside the transaction of the tap. */
export function answerNow(t: Tx, { id, ...card }: CardRecord): void {
  if (card.kind === 'notice') t.updateCard(id, { body: { ...card.body, actions: [] } });
}

/** Nothing waits any more, or the run that it waited for is over. */
export function dropWordWaits(t: Tx, runId: string): void {
  const card = t.prepare(CARD).get([runId]);
  if (card?.['state'] === 'open') t.updateCard(String(card['id']), { state: 'resolved', resolvedBy: null });
}

/**
 * The owner has written to news that waits for them, such as for a yes. It reads that and goes on as work of theirs: with
 * the money of its root and no longer with the depth of the task. A run that was to answer them is not needed then.
 */
export function takesOwner(e: Engine, t: Tx, run: Run): void {
  if (run.link !== 'report') return;
  t.prepare("UPDATE runs SET link = 'result' WHERE id = ?").run([run.id]);
  dropWordWaits(t, run.id);
  for (const next of runsWhere(t, "thread_id = ? AND state = 'queued'", [run.threadId])) {
    writeInputs(t, run.id, [...storedInputs(t, run.id), ...storedInputs(t, next.id)]);
    writeInputs(t, next.id, []);
    moveRun(t, next, 'cancelled', { reason: 'joined', set: { ended_at: e.clock.now() } });
  }
}
