/**
 * The owner-first wait (R-637 point 5). A run the owner did not start may draw on a subscription plan under a signed
 * leave, but not while the owner himself is working or waiting on that very sign-in: it parks instead, as a real
 * `needs_owner` with ref `plan_busy`, and goes on when the sign-in comes free (oldest waiter first, one at a time) or
 * when its total deadline — counted from the FIRST wait, never renewed across the running interludes between waits —
 * falls, which hands it to its chain and never to `out_of_budget`.
 *
 * These prove the row-level state machine the runtime gate and the engine resume share, over the four cases the desk
 * named: a crash between the wait and a reservation, two waiters oldest first, a deadline over two interludes, and the
 * owner starting again exactly at the reservation.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PLAN_BUSY,
  PLAN_BUSY_WAIT_MS,
  beginPlanWait,
  oldestWaiterOn,
  ownerBusyOn,
  planBusyEnd,
  planWaitSince,
  queuedOwnerOn,
  quotaRetry,
  sweepPlanWaits,
} from '../../src/engine/plan-busy.ts';
import { tempStore } from '../support/temp-store.ts';

type Store = ReturnType<typeof tempStore>;
const ACCOUNT = 'anthropic';

/** A run id of the one shape the store allows (`run_` and twenty-six more), from a short name a test can read back. */
const rid = (name: string): string => `run_${name.padEnd(26, '0')}`;

/** Inserts a run with only what these helpers read; `state`, `attended`, `plan_account` and `wait_ref` are the levers.
 * Each run gets its own thread, since a thread holds but one run (R-637 needs none to share). */
function putRun(
  s: Store,
  o: {
    id: string;
    state: string;
    attended?: boolean;
    planAccount?: string | null;
    waitRef?: string | null;
    rootId?: string;
    ended?: boolean;
  },
): void {
  const threadId = s.thread();
  s.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, plan_account, wait_ref, ended_at, created_at)
         VALUES (?, ?, ?, 'main', 'work', 'owner', 'ask', ?, ?, '', 'runtime', 0, 0, 0, ?, ?, ?, ?)`,
      )
      .run([
        ...[o.id, o.rootId ?? o.id, threadId, o.attended ? 1 : 0, o.state, o.planAccount ?? null],
        ...[o.waitRef ?? null, o.ended === true ? s.clock.now() : null, s.clock.now()],
      ]),
  );
}

/** A live leave for the account, so a marked plan turn has something to hang on. */
function putLeave(s: Store): string {
  const id = `pll_${s.newId('run')}`;
  s.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO plan_leaves (id, account_id, work, turns_a_day, signed_at, created_at)
         VALUES (?, ?, 'all', 100, ?, ?)`,
      )
      .run([id, ACCOUNT, s.clock.now(), s.clock.now()]),
  );
  return id;
}

/** A plan turn of a run, on its way or only reserved, so another run reads the sign-in as busy (one turn at a time). */
function holdTurn(s: Store, runId: string, isMarked: boolean): void {
  const leave = putLeave(s);
  s.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO plan_turns
           (id, leave_id, account_id, work, day, run_id, root_id, step_id, attempt, state, marked_at, created_at)
         VALUES (?, ?, ?, 'all', 'd', ?, ?, 'stp', 0, 'held', ?, ?)`,
      )
      .run([`plt_${runId}`, leave, ACCOUNT, runId, runId, isMarked ? s.clock.now() : null, s.clock.now()]),
  );
}

const begin = (s: Store, runId: string): number =>
  s.store.tx((tx) => beginPlanWait(tx, runId, ACCOUNT, s.clock.now()));
const since = (s: Store, runId: string): number | null => s.store.readTx((r) => planWaitSince(r, runId));
const busy = (s: Store, account: string, exceptRunId: string): boolean =>
  s.store.readTx((r) => ownerBusyOn(r, account, exceptRunId));
const oldest = (s: Store, account: string): string | null =>
  s.store.readTx((r) => oldestWaiterOn(r, account));
const end = (s: Store, runId: string): ReturnType<typeof planBusyEnd> =>
  s.store.readTx((r) => planBusyEnd(r, { id: runId, attended: false }, s.clock.now()));

test('PB-1: a crash between the wait and a reservation keeps the mark, and the run never reserved a turn', (t) => {
  const s = tempStore(t);
  const w = rid('w');
  putRun(s, { id: w, state: 'needs_owner', waitRef: PLAN_BUSY });
  const first = begin(s, w);

  // The restart sweep reads the rows alone: the run is still waiting (not ended), so its mark stays and its deadline is
  // the same one it began with — nothing was reserved, so no turn is lost or counted.
  s.store.tx((tx) => sweepPlanWaits(tx));
  assert.equal(since(s, w), first);
  const turns = s.store.readTx((r) =>
    r.prepare('SELECT count(*) AS n FROM plan_turns WHERE run_id = ?').get([w]),
  );
  assert.equal(Number(turns?.['n']), 0);

  // A mark whose run has since ended would never wake, so the next sweep clears it.
  s.store.tx((tx) =>
    tx.prepare("UPDATE runs SET state = 'failed', ended_at = ? WHERE id = ?").run([s.clock.now(), w]),
  );
  s.store.tx((tx) => sweepPlanWaits(tx));
  assert.equal(since(s, w), null);
});

test('PB-2: two waiters go on oldest first, one at a time', (t) => {
  const s = tempStore(t);
  const [a, b] = [rid('a'), rid('b')];
  putRun(s, { id: a, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, a);
  s.clock.set(1000);
  putRun(s, { id: b, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, b);

  // The sign-in is free of the owner: the first to have waited goes on, the younger one keeps waiting.
  assert.equal(oldest(s, ACCOUNT), a);
  assert.equal(end(s, a), 'limit');
  assert.equal(end(s, b), null);

  // The first has gone on (no longer waiting): now the second is the oldest and goes on.
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([a]));
  assert.equal(oldest(s, ACCOUNT), b);
  assert.equal(end(s, b), 'limit');
});

test('PB-3: the deadline is counted from the first wait and not renewed across the interludes between waits', (t) => {
  const s = tempStore(t);
  const w = rid('w');
  putRun(s, { id: w, state: 'needs_owner', waitRef: PLAN_BUSY });
  const first = begin(s, w);

  // An interlude: it went on, ran a while, and waits again. The mark is kept, so the second wait begins where the first
  // did — the deadline is not pushed back.
  s.clock.set(5 * 60_000);
  assert.equal(begin(s, w), first);

  // Make the owner busy on the sign-in: before the deadline the run keeps waiting.
  putRun(s, { id: rid('owner'), state: 'running', attended: true, planAccount: ACCOUNT });
  assert.equal(end(s, w), null);

  // At the whole span from the FIRST wait the deadline falls — even with the owner still busy — and hands it on (`limit`,
  // which the engine turns into a fall to the chain, never `out_of_budget`). The rest of the span reaches `since + 15m`.
  s.clock.set(PLAN_BUSY_WAIT_MS - 5 * 60_000);
  assert.equal(end(s, w), 'limit');
});

test('PB-4: the owner working or on his way on the sign-in holds a run the owner did not start', (t) => {
  const s = tempStore(t);
  const [w, owner, other] = [rid('w'), rid('owner'), rid('other')];
  putRun(s, { id: w, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, w);

  // The owner starts an attended run on the very sign-in, exactly as the waiting run would reserve: it is held.
  putRun(s, { id: owner, state: 'running', attended: true, planAccount: ACCOUNT });
  assert.equal(busy(s, ACCOUNT, w), true);
  assert.equal(end(s, w), null);

  // With no owner at work, a prompt already on its way on the sign-in (another run's marked turn) holds it just the same.
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'needs_owner' WHERE id = ?").run([owner]));
  assert.equal(busy(s, ACCOUNT, w), false);
  holdTurn(s, other, true);
  assert.equal(busy(s, ACCOUNT, w), true);

  // The owner on ANOTHER sign-in, or the run asking of itself, does not count.
  assert.equal(busy(s, 'openai', w), false);
  assert.equal(busy(s, ACCOUNT, other), false);
});

test('PB-4b: a turn that is only reserved holds the sign-in like one on its way, and its end lets the waiter on', (t) => {
  const s = tempStore(t);
  const [w, other] = [rid('w'), rid('other')];
  putRun(s, { id: w, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, w);
  holdTurn(s, other, false);
  assert.equal(busy(s, ACCOUNT, w), true);
  assert.equal(busy(s, ACCOUNT, other), false);
  assert.equal(end(s, w), null);
  s.store.tx((tx) => tx.prepare("UPDATE plan_turns SET state = 'released'").run());
  assert.equal(end(s, w), 'limit');
});

test('PB-5: a still-queued attended owner run holds the sign-in when its model is of the same company', (t) => {
  const s = tempStore(t);
  const asker = rid('asker');
  // A sign-in's company is its part before any profile mark; a key resolves to no plan at all.
  const companyOf = (signIn: string): string => signIn.split(':')[0] ?? signIn;
  const resolved: Record<string, string | null> = {};
  const q = (name: string, to: string | null, o: Partial<Parameters<typeof putRun>[1]> = {}): string => {
    const id = rid(name);
    putRun(s, { id, state: 'queued', attended: true, ...o });
    resolved[id] = to;
    return id;
  };
  const check = (): boolean =>
    s.store.readTx((r) => queuedOwnerOn(r, ACCOUNT, asker, companyOf, (id) => resolved[id] ?? null));

  // A queued owner run resolving to another account of the SAME company holds it (unsure-which-account → busy).
  const same = q('same', 'anthropic:work');
  assert.equal(check(), true);

  // Another company, or a key (no plan), does not.
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'failed', ended_at = 1 WHERE id = ?").run([same]));
  q('other', 'openai');
  q('key', null);
  assert.equal(check(), false);

  // A run PARKED on a question is needs_owner, not queued, so it is not counted though it would resolve to the plan.
  putRun(s, { id: rid('ask'), state: 'needs_owner', attended: true, waitRef: PLAN_BUSY });
  resolved[rid('ask')] = ACCOUNT;
  assert.equal(check(), false);

  // A child of an attended owner run counts; a run already started (plan_account set) does not.
  const root = rid('root');
  putRun(s, { id: root, state: 'running', attended: true });
  q('child', ACCOUNT, { attended: false, rootId: root });
  assert.equal(check(), true);
  s.store.tx((tx) =>
    tx.prepare('UPDATE runs SET plan_account = ? WHERE id = ?').run([ACCOUNT, rid('child')]),
  );
  assert.equal(check(), false);
});

// The flap repair: the END of the wait must ask the SAME question as its START. `planBusyEnd` now takes the queued-owner
// check the gate began the wait with, so a still-queued owner message holds the wait rather than waking a run only to
// refuse it again, over and over at the lease loop's pace. Here the check is a plain switch the test flips, so the state
// machine is read on its own: it must refuse every look while the owner is queued, then let the oldest waiter on just
// once when the queue clears — and the deadline must still end it even while the owner is queued.
test('PB-6: a queued owner message holds the wait by the same check that began it, and lets it on once', (t) => {
  const s = tempStore(t);
  const [a, b] = [rid('a'), rid('b')];
  putRun(s, { id: a, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, a);
  s.clock.set(1000);
  putRun(s, { id: b, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, b);

  let ownerQueued = true;
  const queued = (): boolean => ownerQueued;
  const end2 = (runId: string): ReturnType<typeof planBusyEnd> =>
    s.store.readTx((r) => planBusyEnd(r, { id: runId, attended: false }, s.clock.now(), { queued }));

  // While the owner's message sits queued, no waiter goes on, however often the lease loop looks: counted, never `limit`.
  for (let i = 0; i < 3; i++) assert.equal(end2(a), null, `look ${i} while queued`);
  assert.equal(end2(b), null);

  // The owner's message leaves the queue: now the oldest waiter goes on, and only it (one at a time), exactly once.
  ownerQueued = false;
  assert.equal(end2(a), 'limit');
  assert.equal(end2(b), null);
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([a]));
  assert.equal(end2(b), 'limit');
});

test('PB-6b: the deadline still ends the wait even while the owner message is queued', (t) => {
  const s = tempStore(t);
  const w = rid('w');
  putRun(s, { id: w, state: 'needs_owner', waitRef: PLAN_BUSY });
  begin(s, w);
  const queued = (): boolean => true; // the owner never leaves the queue
  const end2 = (): ReturnType<typeof planBusyEnd> =>
    s.store.readTx((r) => planBusyEnd(r, { id: w, attended: false }, s.clock.now(), { queued }));

  // A breath before the whole span, the queued owner still holds it... (`set` advances the time of day by its argument).
  s.clock.set(PLAN_BUSY_WAIT_MS - 1);
  assert.equal(end2(), null);
  // ...and at the span the deadline hands it to its chain regardless — never a reservation beside the owner for hours.
  s.clock.set(1);
  assert.equal(end2(), 'limit');
});

test('plan-wait.quota: invalid resets have a bounded delay', () => {
  const now = 1_800_000_000_000;
  for (const at of [
    undefined,
    now - 1,
    now + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    now + 365 * 86_400_000,
  ])
    assert.equal(quotaRetry(now, at), now + PLAN_BUSY_WAIT_MS);
  assert.equal(quotaRetry(now, now + 3_600_000), now + 3_600_000);
});
