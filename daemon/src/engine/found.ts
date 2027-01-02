import type { Tx } from '../store/index.ts';
import { noteFound } from './health.ts';
import { sentByEngine } from './registry.ts';
import { actionsWhere, isActive, runsWhere } from './rows.ts';
import { type StoredInput, pushInput, storedInputs } from './run-states.ts';
import type { Action, Run } from './types.ts';

/** Whether the call that made an action has given its answer, which was then that nobody knows yet what came of it. */
const hasAnswered = (t: Pick<Tx, 'prepare'>, a: Action): boolean =>
  t.prepare("SELECT 1 AS n FROM steps WHERE id = ? AND status IN ('done', 'failed')").get([a.stepId]) !==
  undefined;
/**
 * The end of an action that was looked up, for whoever has heard only that it is: the run that made it, as long as it is
 * not over, and then the owner by a card. A run that waits for the owner may do so for hours and says nothing until then,
 * so the card comes as well. A run beside it in the thread may have heard the same. What the engine sends from a card
 * tells of itself there. A call that still waits for the look-up says it itself.
 */
export function tellFound(t: Tx, a: Action, run: Run | null): void {
  if (run === null || sentByEngine(a)) return;
  const input: StoredInput = { kind: 'action_result', actionId: a.id, state: a.state };
  if (isActive(run.state)) {
    if (!hasAnswered(t, a)) return;
    pushInput(t, run, input);
    if (run.state !== 'needs_owner') return;
  } else
    for (const other of runsWhere(t, "thread_id = ? AND state IN ('running', 'needs_owner')", [run.threadId]))
      pushInput(t, other, input);
  // Whoever has settled it themself knows.
  if (a.stateReason === 'lookup') noteFound(t, a);
}
/** The same for a run that is at work, of one that asks nobody for anything. No card tells it once the run is over. */
export function tellRun(t: Tx, a: Action, run: Run | null): void {
  if (run !== null && isActive(run.state) && hasAnswered(t, a))
    pushInput(t, run, { kind: 'action_result', actionId: a.id, state: a.state });
}
/** A waiting run keeps its inputs. An ending run supplies what it had before they were cleared. */
export function tellUnheard(t: Tx, run: Run, left: readonly StoredInput[] = storedInputs(t, run.id)): void {
  for (const i of left) {
    const a = i.kind === 'action_result' ? actionsWhere(t, 'id = ?', [i.actionId])[0] : undefined;
    if (a?.runId === run.id && !sentByEngine(a) && a.stateReason === 'lookup') noteFound(t, a);
  }
}
