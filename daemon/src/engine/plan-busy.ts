/**
 * The owner-first wait (R-637 point 5). A run the owner did not start may draw on a subscription plan under a signed
 * leave — but not while the owner himself is working or waiting on that very sign-in. Rather than fall to its next model,
 * such a run WAITS, as a real `needs_owner` with `needs='limit'` and `wait_ref='plan_busy'`: no card, no push, nothing
 * that says the owner must act. It goes on the moment the sign-in comes free (oldest waiter first, one at a time), or at
 * once if the owner writes in its thread (that resume is the ordinary owner-message one, not handled here); and a total
 * deadline from its FIRST wait — never renewed across the running interludes between waits — sends it down its chain.
 *
 * These are pure SQL over the rows, shared by the plan runtime (which refuses a reservation with `waits` and records the
 * first wait) and the lease engine (which decides when the wait has ended). The sign-in a run's chosen way resolved to is
 * read from `runs.plan_account`, stamped at the choice, so this never derives it from settings that may have changed.
 */
import type { Tx } from '../store/index.ts';
import type { ResumedBy, Run } from './types.ts';

/** The one ref under which the owner-first wait parks; `needs` stays `limit`, so no new `Needs` value is minted. */
export const PLAN_BUSY = 'plan_busy';
/** The total time one run may wait for its sign-in to come free, counted from its FIRST wait and never renewed. */
export const PLAN_BUSY_WAIT_MS = 15 * 60_000;

/**
 * Whether an owner is working or waiting on this sign-in now, so a run that would draw on it unattended must wait (point
 * 5). True when a prompt of another run is already on its way on the sign-in (one turn at a time, point 11), or when an
 * attended run of the owner's — or a run below one — is running on the very sign-in (`plan_account`), with or without a
 * plan turn of its own. A run on another sign-in or model does not count, nor one that is itself only waiting (its state
 * is not `running`). `exceptRunId` is the asking run, which never counts against itself.
 */
export function ownerBusyOn(r: Pick<Tx, 'prepare'>, account: string, exceptRunId: string): boolean {
  const inFlight =
    r
      .prepare(
        "SELECT 1 FROM plan_turns WHERE account_id = ? AND state = 'held' AND marked_at IS NOT NULL AND run_id <> ? LIMIT 1",
      )
      .get([account, exceptRunId]) !== undefined;
  if (inFlight) return true;
  return (
    r
      .prepare(
        `SELECT 1 FROM runs a WHERE a.plan_account = ? AND a.state = 'running' AND a.id <> ?
           AND (a.attended = 1 OR (SELECT b.attended FROM runs b WHERE b.id = a.root_id) = 1) LIMIT 1`,
      )
      .get([account, exceptRunId]) !== undefined
  );
}

/** Records that a run has first waited on a sign-in, keeping the earliest time; a later wait of the same run is a no-op
 * so the deadline is never renewed. Returns the first-wait time the deadline counts from. */
export function beginPlanWait(t: Tx, runId: string, account: string, now: number): number {
  t.prepare(
    'INSERT INTO plan_waits (run_id, account_id, since) VALUES (?, ?, ?) ON CONFLICT (run_id) DO NOTHING',
  ).run([runId, account, now]);
  return Number(t.prepare('SELECT since FROM plan_waits WHERE run_id = ?').get([runId])?.['since'] ?? now);
}

/** When a run first waited on its sign-in, or null if it never did. */
export function planWaitSince(r: Pick<Tx, 'prepare'>, runId: string): number | null {
  const row = r.prepare('SELECT since FROM plan_waits WHERE run_id = ?').get([runId]);
  return row === undefined ? null : Number(row['since']);
}

/** The run ends or its leave goes, so it will never wait again: its mark is dropped. */
export function dropPlanWait(t: Tx, runId: string): void {
  t.prepare('DELETE FROM plan_waits WHERE run_id = ?').run([runId]);
}

/**
 * The oldest run waiting on this sign-in right now, the one to let go on first (one at a time). "Oldest" by the order the
 * rows were first written (`rowid`), not by the stored time: the clock can go back, and what came first is the number, not
 * the time (the store's by-number rule). The row is written once and kept (`ON CONFLICT DO NOTHING`), so its rowid is the
 * run's true first-wait order for its whole wait.
 */
export function oldestWaiterOn(r: Pick<Tx, 'prepare'>, account: string): string | null {
  const row = r
    .prepare(
      `SELECT w.run_id AS id FROM plan_waits w JOIN runs r ON r.id = w.run_id
         WHERE w.account_id = ? AND r.state = 'needs_owner' AND r.wait_ref = ? ORDER BY w.rowid LIMIT 1`,
    )
    .get([account, PLAN_BUSY]);
  return row === undefined ? null : String(row['id']);
}

/**
 * What ends an owner-first wait, from the rows alone. The deadline sends it on (the worker reads its first wait again and
 * falls to the chain, never `out_of_budget`). Otherwise it goes on only when the sign-in is free of the owner AND it is
 * the oldest run waiting on that sign-in — so waiters go one at a time, oldest first. Null: it waits on. An owner message
 * in its thread is not read here; the ordinary owner-message resume handles that before this is reached.
 */
export function planBusyEnd(
  r: Pick<Tx, 'prepare'>,
  run: Pick<Run, 'id' | 'waitUntil'>,
  now: number,
): ResumedBy | null {
  const since = planWaitSince(r, run.id) ?? (run.waitUntil ?? now) - PLAN_BUSY_WAIT_MS;
  if (now >= since + PLAN_BUSY_WAIT_MS) return 'limit';
  const account = accountWaitedOn(r, run.id);
  if (account === null) return 'limit';
  if (ownerBusyOn(r, account, run.id)) return null;
  return oldestWaiterOn(r, account) === run.id ? 'limit' : null;
}

/** The sign-in a waiting run parked on, from its wait mark. */
function accountWaitedOn(r: Pick<Tx, 'prepare'>, runId: string): string | null {
  const row = r.prepare('SELECT account_id AS a FROM plan_waits WHERE run_id = ?').get([runId]);
  return row === undefined ? null : String(row['a']);
}

/** At a start, after a crash or a restore: a mark whose run has ended or is gone will never wake, so it goes (point 5). */
export function sweepPlanWaits(t: Tx): void {
  t.prepare(`DELETE FROM plan_waits WHERE run_id NOT IN (SELECT id FROM runs WHERE ended_at IS NULL)`).run(
    [],
  );
}
