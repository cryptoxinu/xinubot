import { type Tx, openOf } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import type { Engine } from './engine.ts';
import { cancelledBy, markCancelled } from './fence.ts';
import { begunAt, besideWork, endsWith, isBelow, isNews, leftAtWork, macJobsOf } from './links.ts';
import { linkHooks } from './registry.ts';
import { findRun, isActive, isPausedForUpdate, runsWhere } from './rows.ts';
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

/**
 * Every run at work or waiting, and what others began, as a pause does. Any other queued one stays where it is. In the
 * pause of an update only what is at work ends: nobody has stopped the rest. One that waits for the owner goes on with the
 * answer, one that waits for another run with what became of that, and one that has not begun begins afterwards.
 */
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
 * One run and all that ends with it, in the caller's transaction; of a run that is over, what it left at work. When the
 * owner said "stop", it means the next one of the owner's in this thread too, and what was written up to that word counts
 * as read. What came after it starts the next run. The hard words also end what every other run of the thread had left at
 * work by then, what the owner asked beside it, and the news that waits to be told, and code says once what goes on
 * (R-524).
 */
export function cancelTree(e: Engine, t: Tx, run: Run, by: string): Stopped[] {
  const stop = stopMessage(t, run.id, run.threadId);
  const end: End = { state: 'cancelled', reason: by, ...(stop === null ? {} : { readTo: stop.seq }) };
  const next =
    stop === null || !isActive(run.state)
      ? []
      : runsWhere(t, "thread_id = ? AND state = 'queued' AND id <> ?", [run.threadId, run.id]).filter(
          (r) => r.source === 'owner' || (stop.hard && isNews(r) && begunAt(t, r) < stop.seq),
        );
  const left = stop?.hard === true ? leftAtWork(t, run.threadId) : [];
  const others =
    stop?.hard === true
      ? left
          .flatMap((left) => [...endsWith(t, left), ...besideWork(t, left.id)])
          .filter((r) => begunAt(t, r) < stop.seq)
      : [];
  // Marked already: a stop that a crash broke off has said it.
  const isTold = cancelledBy(run) !== null;
  const below = new Map([...endsWith(t, run), ...others].map((r) => [r.id, r]));
  for (const { id } of [...next, run]) below.delete(id);
  const earlier = stop === null ? [] : left.filter((r) => begunAt(t, r) < stop.seq);
  const jobs = new Set([...next, run, ...below.values(), ...earlier].flatMap((r) => macJobsOf(t, r)));
  for (const id of jobs) {
    t.prepare(
      "UPDATE desk_jobs SET stop_requested = 'stopped', can_retry = 0 WHERE id = ? AND stop_requested IS NULL",
    ).run([id]);
    openOf(t).afterCommit.push(() =>
      queueMicrotask(() => {
        void e.h.optional('ownMacWork')?.stop(id);
      }),
    );
  }
  const stopped = [
    ...next.map((r) => cancelOne(e, t, r, end)),
    ...[...below.values()].map((r) => cancelOne(e, t, r, { state: 'cancelled', reason: 'parent' })),
    ...(isActive(run.state) ? [cancelOne(e, t, run, end)] : []),
  ];
  if (stop !== null && stopped.length > 0 && !isTold) linkHooks()?.stopped(t, run.threadId);
  return stopped;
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
  const keeps = isPausedForUpdate(t);
  const begun = e.activeRuns(t).filter((r) => (keeps ? isAtWork(r) : r.state !== 'queued' || isBelow(r)));
  const all = new Map(begun.flatMap((run) => [...endsWith(t, run), run]).map((r) => [r.id, r]));
  return [...all.values()].map((run) => cancelOne(e, t, run, { state: 'cancelled', reason: by }));
}

/** The computer that an owner has taken over does not outlive this process, but every other wait lies in the store. */
const isAtWork = (r: Run): boolean => r.state === 'running' || r.needs === 'owner_takeover';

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
