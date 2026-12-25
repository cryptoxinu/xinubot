import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { markCancelled } from './fence.ts';
import { endsWith, isBelow, leftAtWork } from './links.ts';
import { linkHooks } from './registry.ts';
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
    return cancelTree(e, t, run, by);
  });
  return { ended: finishStops(e, stopped) };
}

/** Every run at work or waiting, and what others began, as a pause does. Any other queued one stays where it is. */
export async function cancelActive(e: Engine, by: string): Promise<void> {
  await finishStops(
    e,
    e.store.tx((t) => cancelAll(e, t, by)),
  );
}

interface Stopped {
  runId: string;
  end: End;
  working: boolean;
}

/**
 * One run and all that ends with it, in the caller's transaction; of a run that is over, what it left at work. When the
 * owner said "stop", it means the next one of the owner's in this thread too, and what was written up to that word counts
 * as read. What came after it starts the next run. The hard words also end what every other run of the thread had left at
 * work by then, and code says what goes on (R-524).
 */
export function cancelTree(e: Engine, t: Tx, run: Run, by: string): Stopped[] {
  const stop = stopMessage(t, run.id, run.threadId);
  const end: End = { state: 'cancelled', reason: by, ...(stop === null ? {} : { readTo: stop.seq }) };
  const next =
    stop === null || !isActive(run.state)
      ? []
      : runsWhere(t, "thread_id = ? AND state = 'queued' AND source = 'owner' AND id <> ?", [
          ...[run.threadId, run.id],
        ]);
  const others =
    stop?.hard === true
      ? leftAtWork(t, run.threadId)
          .flatMap((left) => endsWith(t, left))
          .filter((r) => r.createdAt <= stop.at)
      : [];
  const below = new Map([...endsWith(t, run), ...others].map((r) => [r.id, r]));
  for (const { id } of [...next, run]) below.delete(id);
  const stopped = [
    ...next.map((r) => cancelOne(e, t, r, end)),
    ...[...below.values()].map((r) => cancelOne(e, t, r, { state: 'cancelled', reason: 'parent' })),
    ...(isActive(run.state) ? [cancelOne(e, t, run, end)] : []),
  ];
  if (stop !== null && stopped.length > 0) linkHooks()?.stopped(t, run.threadId);
  return stopped;
}

/** As `cancelActive`, in the caller's transaction. */
export function cancelAll(e: Engine, t: Tx, by: string): Stopped[] {
  const begun = e.activeRuns(t).filter((r) => r.state !== 'queued' || isBelow(r));
  const all = new Map(begun.flatMap((run) => [...endsWith(t, run), run]).map((r) => [r.id, r]));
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

async function finishStops(e: Engine, stopped: readonly Stopped[]): Promise<void> {
  await Promise.all(stopped.filter((s) => s.working).map((s) => e.workers.stop(s.runId, s.end)));
}
