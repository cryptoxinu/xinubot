/**
 * The owner-first wait (R-637 point 5). A run the owner did not start may draw on a subscription plan under a signed
 * leave — but not while the owner himself is working or waiting on that very sign-in. Rather than fall to its next model,
 * such a run WAITS, as a real `needs_owner` with `needs='limit'` and `wait_ref='plan_busy'`: no card, no push, nothing
 * that says the owner must act. It goes on the moment the sign-in comes free (oldest waiter first, one at a time), or at
 * once if the owner writes in its thread (that resume is the ordinary owner-message one, not handled here); and a total
 * deadline from its FIRST wait — never renewed across the running interludes between waits — sends it down its chain.
 *
 * The same wait serves a run whose share of the day is used up while no other model may take over (R-718): its row says
 * when the next day begins (`opens_at`), and until then it waits for that and not for the owner.
 *
 * These are pure SQL over the rows, shared by the plan runtime (which refuses a reservation with `waits` and records the
 * first wait) and the lease engine (which decides when the wait has ended). The sign-in a run's chosen way resolved to is
 * read from `runs.plan_account`, stamped at the choice, so this never derives it from settings that may have changed.
 */
import type { Tx } from '../store/index.ts';
import type { ResumedBy, Run } from './types.ts';

/** The one ref under which the owner-first wait parks; `needs` stays `limit`, so no new `Needs` value is minted. */
export const PLAN_BUSY = 'plan_busy';
export const PLAN_QUOTA = 'plan_quota';
export const isPlanWait = (ref?: string): boolean => ref === PLAN_BUSY || ref === PLAN_QUOTA;

/** Never spin on an expired reset or trust an implausibly distant vendor timestamp. */
export function quotaRetry(now: number, reset: unknown): number {
  return typeof reset === 'number' &&
    Number.isSafeInteger(reset) &&
    reset >= now + 60_000 &&
    reset <= now + 86_400_000
    ? reset
    : now + PLAN_BUSY_WAIT_MS;
}
/** The total time one run may wait for its sign-in to come free, counted from its FIRST wait and never renewed. */
export const PLAN_BUSY_WAIT_MS = 15 * 60_000;

/**
 * Whether another run has a turn on this sign-in: from its reservation on, and not only once its prompt is on its way, or
 * two could start a program each (point 11). Who reserves, who sends and who wakes a waiting run all ask this.
 */
export function isTurnTakenOn(r: Pick<Tx, 'prepare'>, account: string, exceptRunId: string): boolean {
  return (
    r
      .prepare("SELECT 1 FROM plan_turns WHERE account_id = ? AND state = 'held' AND run_id <> ? LIMIT 1")
      .get([account, exceptRunId]) !== undefined
  );
}

/**
 * Whether an owner is working or waiting on this sign-in now, so a run that would draw on it unattended must wait (point
 * 5). True when another run has a turn on the sign-in (one at a time, point 11), or when an attended run of the owner's —
 * or a run below one — is running on the very sign-in (`plan_account`), with or without a plan turn of its own. A run on
 * another sign-in or model does not count, nor one that is itself only waiting (its state is not `running`).
 * `exceptRunId` is the asking run, which never counts against itself.
 */
export function ownerBusyOn(r: Pick<Tx, 'prepare'>, account: string, exceptRunId: string): boolean {
  if (isTurnTakenOn(r, account, exceptRunId)) return true;
  return (
    r
      .prepare(
        `SELECT 1 FROM runs a WHERE a.plan_account = ? AND a.state = 'running' AND a.id <> ?
           AND (a.attended = 1 OR (SELECT b.attended FROM runs b WHERE b.id = a.root_id) = 1) LIMIT 1`,
      )
      .get([account, exceptRunId]) !== undefined
  );
}

/**
 * Whether an attended owner run is QUEUED (not started, so its row carries no `plan_account` yet) whose model, as the
 * planner resolves it now, would go to a plan of the SAME COMPANY as `account` — so a run the owner did not start waits
 * rather than take the sign-in before the owner's own just-arrived message has even run (R-637 point 5). It covers the
 * window `ownerBusyOn` cannot: a plan_turn is marked and a run runs only once a run has started, but an owner message in
 * another thread sits queued first. A run that itself waits on a question (`needs_owner`), a budget or a time is not in
 * the `queued` set, so it holds nothing for hours. The COMPANY is compared, not the exact sign-in, so a second account
 * of the same vendor counts too, and "unsure which account" errs to busy — the error is only a short wait the deadline
 * still ends. `companyOf` maps a sign-in to its vendor; `resolvedAccountOf` is the sign-in a queued run would resolve to
 * now (the planner's own choice), or null if it would not go to a plan at all.
 */
export function queuedOwnerOn(
  r: Pick<Tx, 'prepare'>,
  account: string,
  exceptRunId: string,
  companyOf: (signIn: string) => string,
  resolvedAccountOf: (runId: string) => string | null,
): boolean {
  const company = companyOf(account);
  const ids = r
    .prepare(
      `SELECT a.id AS id FROM runs a WHERE a.state = 'queued' AND a.plan_account IS NULL AND a.id <> ?
         AND (a.attended = 1 OR (SELECT b.attended FROM runs b WHERE b.id = a.root_id) = 1)`,
    )
    .all([exceptRunId])
    .map((row) => String(row['id']));
  return ids.some((id) => {
    const acc = resolvedAccountOf(id);
    return acc !== null && companyOf(acc) === company;
  });
}

/** Records that a run has first waited on a sign-in, keeping the earliest time; a later wait of the same run is a no-op
 * so the deadline is never renewed. One that has waited for its share begins anew. Returns the first-wait time the
 * deadline counts from. */
export function beginPlanWait(t: Tx, runId: string, account: string, now: number): number {
  t.prepare(
    `INSERT INTO plan_waits (run_id, account_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT (run_id) DO UPDATE SET account_id = excluded.account_id, created_at = excluded.created_at,
         opens_at = NULL WHERE opens_at IS NOT NULL`,
  ).run([runId, account, now]);
  return Number(
    t.prepare('SELECT created_at AS since FROM plan_waits WHERE run_id = ?').get([runId])?.['since'] ?? now,
  );
}

/** The run waits for the next day, as the share of this one is used up (R-718). */
export function beginShareWait(
  t: Tx,
  w: { runId: string; account: string; now: number; opensAt: number },
): void {
  t.prepare(
    `INSERT INTO plan_waits (run_id, account_id, created_at, opens_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (run_id) DO UPDATE SET account_id = excluded.account_id, created_at = excluded.created_at,
         opens_at = excluded.opens_at`,
  ).run([w.runId, w.account, w.now, w.opensAt]);
}

/** When a run first waited on its sign-in, or null if it never did. */
export function planWaitSince(r: Pick<Tx, 'prepare'>, runId: string): number | null {
  const row = r.prepare('SELECT created_at AS since FROM plan_waits WHERE run_id = ?').get([runId]);
  return row === undefined ? null : Number(row['since']);
}

/** The run ends or its leave goes, so it will never wait again: its mark is dropped. */
export function dropPlanWait(t: Tx, runId: string): void {
  const wait = t
    .prepare('DELETE FROM plan_waits WHERE run_id = ? RETURNING account_id, opens_at')
    .get([runId]);
  if (wait === undefined || wait['opens_at'] === null) return;
  const account = String(wait['account_id']);
  if (
    t.prepare('SELECT 1 FROM plan_waits WHERE account_id = ? AND opens_at IS NOT NULL').get([account]) !==
    undefined
  )
    return;
  const notices = t
    .prepare("SELECT id FROM cards WHERE kind='notice' AND state='open' AND json_extract(body, '$.code')=?")
    .all([`plan_share_used:${account}`]);
  for (const row of notices) t.updateCard(String(row['id']), { state: 'superseded' });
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
         WHERE w.account_id = ? AND w.opens_at IS NULL AND r.state = 'needs_owner' AND r.wait_ref = ? ORDER BY w.rowid LIMIT 1`,
    )
    .get([account, PLAN_BUSY]);
  return row === undefined ? null : String(row['id']);
}

/**
 * What ends an owner-first wait, from the rows alone. The deadline sends it on (the worker reads its first wait again and
 * falls to the chain, never `out_of_budget`). Otherwise it goes on only when the sign-in is free of the owner AND it is
 * the oldest run waiting on that sign-in — so waiters go one at a time, oldest first. Null: it waits on. An owner message
 * in its thread is not read here; the ordinary owner-message resume handles that before this is reached.
 *
 * The owner is "on" the sign-in by the SAME question the gate asked when it began the wait: `ownerBusyOn` from the rows,
 * OR `queued` — an attended owner message still sitting in the queue on a sign-in of the same company, resolved the
 * owner's own way (R-637 point 5). Without `queued` here the wait would end on narrower terms than it began on, and a
 * queued owner message would wake the parked run, be refused, park it again, loop at the lease loop's pace — the flap.
 * `queued` is injected (the engine takes no model nor settings dependency of its own); absent, only `ownerBusyOn` holds.
 *
 * One that waits for its share goes on when the next day begins, or as soon as `usedUp` says no: the owner has allowed
 * more turns, or has taken the leave back, and then the run hears that.
 */
export function planBusyEnd(
  r: Pick<Tx, 'prepare'>,
  run: Pick<Run, 'id' | 'waitUntil' | 'attended'>,
  now: number,
  {
    queued,
    usedUp,
  }: {
    queued?: ((r: Pick<Tx, 'prepare'>, account: string, exceptRunId: string) => boolean) | undefined;
    usedUp?:
      ((r: Pick<Tx, 'prepare'>, run: Pick<Run, 'id' | 'attended'>, account: string) => boolean) | undefined;
  } = {},
): ResumedBy | null {
  const share = r
    .prepare(
      'SELECT account_id AS a, opens_at AS at FROM plan_waits WHERE run_id = ? AND opens_at IS NOT NULL',
    )
    .get([run.id]);
  if (share !== undefined) {
    const isOpen = now >= Number(share['at']) || usedUp?.(r, run, String(share['a'])) === false;
    return isOpen ? 'limit' : null;
  }
  const since = planWaitSince(r, run.id) ?? (run.waitUntil ?? now) - PLAN_BUSY_WAIT_MS;
  if (now >= since + PLAN_BUSY_WAIT_MS) return 'limit';
  const account = accountWaitedOn(r, run.id);
  if (account === null) return 'limit';
  if (ownerBusyOn(r, account, run.id) || (queued?.(r, account, run.id) ?? false)) return null;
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
