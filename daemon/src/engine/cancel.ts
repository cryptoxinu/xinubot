import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { markCancelled } from './fence.ts';
import { activeBelow } from './lease.ts';
import { actionsWhere, findRun, isActive, runsWhere } from './rows.ts';
import { type End, byPolicy, endRun } from './run-end.ts';
import { sentByEngine } from './registry.ts';
import type { Run } from './types.ts';
import { wasToldToStop } from './stop-words.ts';

/**
 * Cancels a run with everything below it (rule 17). What does not work at this moment ends at once; a run at work is
 * marked in the same transaction, so that it starts nothing more and a crash does not bring it back. `ended`
 * resolves when the last has ended, within two seconds.
 */
export function cancelRun(e: Engine, runId: string, by: string): { ended: Promise<void> } {
  const stopped = e.store.tx((t) => {
    const run = findRun(t, runId);
    if (run === null) throw new XinuError('not_found', 'no such run');
    if (!isActive(run.state)) return [];
    const readAll = wasToldToStop(t, run.id, run.threadId);
    // "Stop" means the next one in this thread too, when it is the owner's.
    const next = readAll
      ? runsWhere(t, "thread_id = ? AND state = 'queued' AND source = 'owner'", [run.threadId])
      : [];
    return [
      ...next
        .filter((r) => r.id !== run.id)
        .map((r) => cancelOne(e, t, r, { state: 'cancelled', reason: by })),
      ...activeBelow(t, run).map((child) => cancelOne(e, t, child, { state: 'cancelled', reason: 'parent' })),
      cancelOne(e, t, run, {
        state: 'cancelled',
        reason: by,
        ...(readAll ? { readAll: true as const } : {}),
      }),
    ];
  });
  return { ended: finishStops(e, stopped) };
}

/** Every run at work or waiting, as a pause does. Queued ones stay where they are. */
export async function cancelActive(e: Engine, by: string): Promise<void> {
  const stopped = e.store.tx((t) =>
    e
      .activeRuns(t)
      .filter((r) => r.state !== 'queued')
      .map((run) => cancelOne(e, t, run, { state: 'cancelled', reason: by })),
  );
  await finishStops(e, stopped);
}

interface Stopped {
  runId: string;
  end: End;
  working: boolean;
}

function cancelOne(e: Engine, t: Tx, run: Run, end: End): Stopped {
  e.queue.forget(run.id);
  const working = e.workers.has(run.id);
  if (!working) endRun(e, t, run, end);
  else {
    markCancelled(t, run.id, end.reason ?? 'owner');
    for (const a of actionsWhere(t, "run_id = ? AND state IN ('proposed', 'approved')", [run.id]))
      if (!sentByEngine(a) || byPolicy(a)) e.states.supersede(t, a.id, 'run_ended');
  }
  return { runId: run.id, end, working };
}

async function finishStops(e: Engine, stopped: readonly Stopped[]): Promise<void> {
  await Promise.all(stopped.filter((s) => s.working).map((s) => e.workers.stop(s.runId, s.end)));
}
