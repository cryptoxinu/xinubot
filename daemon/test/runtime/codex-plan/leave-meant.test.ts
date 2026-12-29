/**
 * R-637 proof 6 (the Codex mark), end to end through the whole Codex daemon with no forced lane.
 *
 * codex-plan reuses the shared ClaudePlanRuntime, where the send() mark is the last gate before `session.push`
 * (proved at the unit level by `R-637.6` in `runtime.test.ts`, which also shows a leave taken back in the
 * picture-read gap pushes nothing). Here we prove the wiring end to end: a routine the owner did not start reaches
 * the FakeCodex program and marks one turn on the plan sign-in ONLY under a signed leave. With no leave nothing is
 * sent to the Codex plan and no turn is marked — the run does not strand, it comes to rest on the next model.
 *
 * Since `session.push` is what drives the Codex `turn/start`, a prompt in `d.codex.heard` means the mark passed and
 * the turn went out; its absence means the gate held. Together with `R-637.6` this closes finding 6 for Codex.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { type Lab, lab, signIn } from '../../support/codex-lab.ts';
import { until } from '../../support/engine-start.ts';

/** The routine's run row, the newest one begun by itself. */
const routineRun = (d: Lab): Record<string, unknown> | undefined =>
  d.rows('SELECT id, state FROM runs WHERE automation IS NOT NULL ORDER BY created_at DESC LIMIT 1')[0];

/** Whether the routine's run has been decided — it is no longer queued or at work, so its lane is settled. */
const decided = (d: Lab): boolean => {
  const run = routineRun(d);
  return run !== undefined && run['state'] !== 'queued' && run['state'] !== 'running';
};

/** How many turns the account has marked sent — a prompt that really went out on the plan sign-in. */
const markedOn = (d: Lab, account: string): number =>
  Number(
    d.rows(
      'SELECT count(*) AS n FROM plan_turns WHERE account_id = ? AND marked_at IS NOT NULL',
      account,
    )[0]?.['n'] ?? 0,
  );

/** A routine that asks a model in a conversation of its own; it names no model, so it asks the background chain. */
const routine = () => automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY });

test('codex.leave_meant: a leave lets a routine reach the Codex plan and mark one turn', async (t) => {
  const d = await lab(t);
  await d.host.need('scheduler');
  await signIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account: d.account,
    work: 'all',
    turnsPerDay: 10,
  });
  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');
  await until(
    'the routine reached the Codex plan or came to rest',
    () => d.codex.heard.includes('Look at the shop.') || decided(d),
  );
  assert.ok(
    d.codex.heard.includes('Look at the shop.'),
    `the routine never reached the Codex plan: ${d.lines.slice(-12).join('')}`,
  );
  assert.equal(markedOn(d, d.account), 1, 'one turn was reserved and marked on the Codex plan sign-in');
});

test('codex.leave_meant: with no leave the routine sends nothing to the Codex plan', async (t) => {
  const d = await lab(t);
  await d.host.need('scheduler');
  await signIn(d);
  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');
  await until('the routine came to rest', () => decided(d));
  assert.ok(
    !d.codex.heard.includes('Look at the shop.'),
    `nothing may reach the Codex plan without a leave: ${d.lines.slice(-12).join('')}`,
  );
  assert.equal(markedOn(d, d.account), 0, 'no turn was marked without a leave');
});

/** A run id of the one shape the store allows: `run_` and twenty-six more, from a short name a test can read back. */
const rid = (name: string): string => `run_${name.padEnd(26, '0')}`;
/** The id of a thread the device just made. */
const tid = (x: Record<string, unknown>): string => String((x['thread'] as { id: string }).id);
/** Whether the routine has come to rest on the busy sign-in: a real `needs_owner` with the `plan_busy` wait ref. With
 * the flap repaired the end of the wait asks the same queued-owner question as its start, so a routine held off a sign-in
 * the owner is queued on parks there and STAYS — it does not wake, get refused and park again at the lease loop's pace. */
const parkedOnSignIn = (d: Lab): boolean => {
  const run = d.rows(
    'SELECT state, wait_ref FROM runs WHERE automation IS NOT NULL ORDER BY created_at DESC LIMIT 1',
  )[0];
  return run !== undefined && run['state'] === 'needs_owner' && run['wait_ref'] === 'plan_busy';
};

/** Inserts a bare run row with only the columns the queue and the planner read; the rest default to null. */
function putRun(
  d: Lab,
  o: {
    id: string;
    thread: string;
    state: string;
    source: string;
    origin: string;
    attended: boolean;
    leaseUntil?: number;
  },
): void {
  const now = d.host.clock.now();
  d.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, origin, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, lease_until, created_at)
         VALUES (?, ?, ?, 'primary', 'personal', ?, ?, 'ask', ?, ?, '', 'native', 0, 0, 0, ?, ?)`,
      )
      .run([
        o.id,
        o.id,
        o.thread,
        o.source,
        o.origin,
        o.attended ? 1 : 0,
        o.state,
        o.leaseUntil ?? null,
        now,
      ]),
  );
}

// R-637 point 5, the Codex wiring: an attended owner turn can be QUEUED in another thread (the owner has just written
// there) with no plan_account stamped on the row yet. A routine the owner did not start must defer to it even for the
// ChatGPT plan: `codex-plan` builds its leave engine with the SAME `queuedBusy` the Claude plan uses, so the runtime
// gate resolves the queued turn its own way (the planner) and, when it would draw on a sign-in of this company, holds
// the routine back before it takes the sign-in. Here the queued owner run is pinned queued by a running sibling in its
// thread, so the queue never starts it and `ownerBusyOn` (which reads a stamped account or an in-flight turn) never sees
// it: only the queued check can hold the routine. RED before the fix, when `codex-plan` built PlanLeaves without
// `queuedBusy`: the routine ran straight on and marked a turn on the plan beside the owner's own queued message.
test('codex.leave_meant: a routine waits while the owner sits QUEUED on the sign-in in another thread', async (t) => {
  const d = await lab(t);
  await d.host.need('scheduler');
  await signIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account: d.account,
    work: 'all',
    turnsPerDay: 10,
  });

  const ownerThread = tid(await d.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' }));
  // The running sibling keeps the thread out of the queue's leasable set, so the owner turn below stays queued the
  // whole test (its lease is held far out, so no sweep reclaims it meanwhile).
  putRun(d, {
    ...{
      id: rid('block'),
      thread: ownerThread,
      state: 'running',
      source: 'bot',
      origin: 'other',
      attended: false,
    },
    leaseUntil: d.host.clock.now() + 3_600_000,
  });
  // The owner's own attended turn, still only queued and not yet stamped: the planner resolves it to this ChatGPT plan.
  putRun(d, {
    id: rid('ownerq'),
    thread: ownerThread,
    state: 'queued',
    source: 'owner',
    origin: 'owner',
    attended: true,
  });

  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');

  // Without the wiring the routine reaches the plan in a beat (as the leave-lets-it test above shows); with it, the
  // owner-first wait holds it off the sign-in. It comes to rest on the busy sign-in (a definite state, not a timed hope)
  // and, since the wait's end asks the same queued-owner question as its start, it stays there with no churn — so having
  // parked is proof enough it took nothing: parking and reaching the plan are the gate's two exclusive outcomes.
  await until(
    'the routine parked on the busy sign-in or reached the Codex plan',
    () => parkedOnSignIn(d) || d.codex.heard.includes('Look at the shop.') || markedOn(d, d.account) > 0,
  );
  assert.ok(
    parkedOnSignIn(d),
    `the routine must park on the sign-in while the owner is queued, not take it: ${d.lines.slice(-12).join('')}`,
  );
  assert.equal(markedOn(d, d.account), 0, 'no turn was marked beside the owner’s queued message');
});
