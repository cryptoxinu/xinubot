import { type Tx, openOf } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { markCancelled } from './fence.ts';
import { findRun, isActive, runsWhere } from './rows.ts';
import { type End, endRun, endWork } from './run-end.ts';
import { stopMessage } from './stop-words.ts';
import type { Run } from './types.ts';

/**
 * Cancels a run with everything below it (rule 17). What does not work at this moment ends at once; a run at work is
 * marked in the same transaction, so that it starts nothing more and a crash does not bring it back. `ended`
 * resolves when the last has ended, within two seconds.
 */
export function cancelRun(e: Engine, runId: string, by: string): { ended: Promise<void> } {
  const stopped = e.store.tx((t) => {
    const run = findRun(t, runId);
    if (run === null) throw new XinuError('not_found', 'no such run');
    return isActive(run.state) ? cancelTree(e, t, run, by) : [];
  });
  return { ended: finishStops(e, stopped) };
}

/** Every run at work or waiting with what is below it, as a pause does. Any other queued one stays where it is. */
export async function cancelActive(e: Engine, by: string): Promise<void> {
  await finishStops(
    e,
    e.store.tx((t) => cancelAll(e, t, by)),
  );
}

export interface Stopped {
  runId: string;
  end: End;
  working: boolean;
}

/**
 * One run and all below it, in the caller's transaction. When the owner said "stop", it means the next one of the owner's
 * in this thread too, and what was written up to that word counts as read. What came after it starts the next run.
 */
export function cancelTree(e: Engine, t: Tx, run: Run, by: string): Stopped[] {
  const stop = stopMessage(t, run.id, run.threadId);
  const end: End = { state: 'cancelled', reason: by, ...(stop === null ? {} : { readTo: stop }) };
  const next =
    stop === null
      ? []
      : runsWhere(t, "thread_id = ? AND state = 'queued' AND source = 'owner' AND id <> ?", [
          ...[run.threadId, run.id],
        ]);
  return [
    ...next.map((r) => cancelOne(e, t, r, end)),
    ...activeBelow(t, run).map((child) => cancelOne(e, t, child, { state: 'cancelled', reason: 'parent' })),
    cancelOne(e, t, run, end),
  ];
}

/** Ends every run bound to this mandate, in the transaction that stops it. What works is told after its commit. */
export function cancelMandate(e: Engine, t: Tx, mandateId: string): void {
  const runs = runsWhere(t, "mandate = ? AND state IN ('queued', 'running', 'needs_owner')", [mandateId]);
  const stopped = new Map(
    runs
      .flatMap((run) => {
        // One above it may have taken it along.
        const now = findRun(t, run.id);
        return now === null || !isActive(now.state) ? [] : cancelTree(e, t, now, 'mandate');
      })
      .map((s) => [s.runId, s]),
  );
  openOf(t).afterCommit.push(() => {
    finishStops(e, [...stopped.values()]).catch((error: unknown) =>
      e.log.error('engine.cancel', error, { mandate: mandateId }),
    );
    e.queue.pulse();
  });
}

/** As `cancelActive`, in the caller's transaction. */
export function cancelAll(e: Engine, t: Tx, by: string): Stopped[] {
  const begun = e.activeRuns(t).filter((r) => r.state !== 'queued');
  const all = new Map(begun.flatMap((run) => [...activeBelow(t, run), run]).map((r) => [r.id, r]));
  return [...all.values()].map((run) => cancelOne(e, t, run, { state: 'cancelled', reason: by }));
}

function cancelOne(e: Engine, t: Tx, run: Run, end: End): Stopped {
  e.queue.forget(run.id);
  const working = e.workers.has(run.id);
  if (!working) endRun(e, t, run, end);
  else {
    markCancelled(t, run.id, end.reason ?? 'owner');
    endWork(e, t, run, 'winds_down');
  }
  return { runId: run.id, end, working };
}

export async function finishStops(e: Engine, stopped: readonly Stopped[]): Promise<void> {
  await Promise.all(stopped.filter((s) => s.working).map((s) => e.workers.stop(s.runId, s.end)));
}

/** The runs below this one that have not ended, the deepest first; also those below one that has. */
function activeBelow(t: Pick<Tx, 'prepare'>, run: Run): Run[] {
  return runsWhere(t, 'parent_id = ?', [run.id]).flatMap((child) => [
    ...activeBelow(t, child),
    ...(isActive(child.state) ? [child] : []),
  ]);
}
