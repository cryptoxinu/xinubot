/**
 * Proofs for R-637 findings 1 and 3, against the requests that really go out through the whole daemon (not a forced
 * lane): a routine that nobody attends runs in a conversation of its own.
 *
 *  1. With a signed leave that conversation STARTS and its prompt reaches the plan — the fresh conversation is no "long
 *     break of the owner" that would strand it on the native lane; without a leave it comes to REST with a reason, it
 *     does not wait for ever.
 *  3. The routine asks the models of its OWN chain — the one for work in the background — on its OWN sign-in, so the
 *     reservation, the account and the prompt all go there, even when the talk of its bot is set to another model.
 *
 * `leave_meant.starts` and `leave_meant.own_chain` are RED without the repair aeecf35bf4 (`laneAfterBreak` counted the
 * fresh conversation as a break of the owner, and `resolvedFor` followed the talk's choice) and GREEN with it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { until } from '../../support/model-lab.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { accountId } from '../../support/sign-in.ts';
import { SECOND, fixed, main, says, second, sign } from '../../support/two-models.ts';
import { answers, planDaemon, planSignIn } from '../../support/plan-daemon.ts';
import type { PlanDaemon } from '../../support/plan-daemon.ts';

const TERMINAL = new Set([
  'succeeded',
  'nothing_to_do',
  'failed',
  'cancelled',
  'outcome_unknown',
  'out_of_budget',
]);

/** The routine's run row, the newest one begun by itself. */
const routineRun = (d: PlanDaemon): Record<string, unknown> | undefined =>
  d.rows('SELECT id, state FROM runs WHERE automation IS NOT NULL ORDER BY created_at DESC LIMIT 1')[0];

/** Whether the routine's run has come to rest (terminal). */
const atRest = (d: PlanDaemon): boolean => {
  const run = routineRun(d);
  return run !== undefined && TERMINAL.has(String(run['state']));
};

/** Whether the routine's run has been decided — it is no longer queued or at work, so its lane is settled. */
const decided = (d: PlanDaemon): boolean => {
  const run = routineRun(d);
  return run !== undefined && run['state'] !== 'queued' && run['state'] !== 'running';
};

/** How many turns the account has marked sent — a prompt that really went out on the plan sign-in. */
const markedOn = (d: PlanDaemon, account: string): number =>
  Number(
    d.rows(
      'SELECT count(*) AS n FROM plan_turns WHERE account_id = ? AND marked_at IS NOT NULL',
      account,
    )[0]?.['n'] ?? 0,
  );

/**
 * A routine that asks a model in a conversation of its own. It names no model, so it asks the one for work in the
 * background (rule 21); a signed leave decides whether that may be the plan.
 */
const routine = () => automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY });

test('leave_meant.starts: a leave lets a routine in its own fresh conversation reach the plan', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], { force: false });
  await d.host.need('scheduler');
  const account = planSignIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 10,
  });
  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');
  await until('the routine finished', () => d.probe.sessions.length > 0 || decided(d));
  // The fresh conversation was not stranded on the native lane: the prompt went out on the plan.
  assert.ok(
    d.probe.sessions.length > 0,
    `the routine never reached the plan: ${d.lines.slice(-12).join('')}`,
  );
  assert.equal(markedOn(d, account), 1, 'one turn was reserved and marked on the plan sign-in');
});

test('leave_meant.no_leave: with no leave and no other model the routine comes to rest, it does not wait for ever', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], { force: false });
  await d.host.need('scheduler');
  planSignIn(d);
  // No leave is signed.
  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');
  await until('the routine came to rest', () => atRest(d), 20_000).catch(() => undefined);
  assert.equal(d.probe.sessions.length, 0, 'with no leave the plan is never asked');
  const run = routineRun(d);
  assert.ok(
    run !== undefined && TERMINAL.has(String(run['state'])),
    `the routine did not come to rest: ${String(run?.['state'])}`,
  );
});

test('leave_meant.own_chain: a routine asks its own background model, not the talk of its bot (finding 3)', async (t) => {
  // Two sign-ins: the plan `main` (the owner's account) and a native `second`. The routine's own model — the one for
  // work in the background — is the plan; the talk of the bot is the native one.
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    signIns: [SECOND],
    native: [says('other', 'From the key.')],
  });
  await d.host.need('scheduler');
  await d.host.need('bots');
  const account = planSignIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 10,
  });
  const choose = (role: string, ref: JsonObject): Promise<unknown> =>
    d.phone.change('POST', '/models/choice', { role, scope: 'space', id: 'personal', choice: fixed(ref) });
  await choose('talk', { ...second, profile: accountId('B') });
  await choose('background', { ...main, profile: account });
  const app = automationApp(d.phone);
  await app.on(routine());
  await app.run('shop');
  await until('the routine finished', () => d.probe.sessions.length > 0 || decided(d));
  // The reservation, the account and the prompt all went to the routine's own sign-in, not the talk's `second`.
  assert.ok(
    d.probe.sessions.length > 0,
    `the routine never reached the plan: ${d.lines.slice(-12).join('')}`,
  );
  assert.equal(markedOn(d, account), 1, 'the turn was reserved and marked on the routine’s own sign-in');
  assert.equal(markedOn(d, accountId('B')), 0, 'nothing was reserved on the talk’s sign-in');
});

/**
 * R-637 invariant, from the desk on CHANGES 1362 (c2ba8a782f): a plan that stands BEHIND a model that is no plan may
 * never be reached silently by the native lane. Either the chain reaches it (only under a leave) or the sheet does not
 * name it. The sheet (`mindsOf`) and the native chain are the same `aloneChain`/`withoutPlans`, run with no coverage,
 * so both drop every plan: the owner can never sign a sheet that names a plan the native lane then skips without a word.
 */
test('leave_meant.plan_behind: a plan set behind a native model is dropped from both the sheet and the native lane', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    force: false,
    signIns: [SECOND],
    native: [says('other', 'From the key.')],
  });
  await d.host.need('scheduler');
  await d.host.need('bots');
  const account = planSignIn(d);
  // No leave is signed.
  const choose = (role: string, ...refs: JsonObject[]): Promise<unknown> =>
    d.phone.change('POST', '/models/choice', {
      role,
      scope: 'space',
      id: 'personal',
      choice: fixed(...refs),
    });
  // The routine's background chain: the native key first, the owner's plan behind it. Putting a key at background
  // scope is a change the owner signs.
  await choose('background', { ...second, profile: accountId('B') }, { ...main, profile: account });
  await sign(d);
  const app = automationApp(d.phone);
  await app.on(routine());
  // The sheet the owner signs names the native model, never the plan standing behind it.
  const sheet = (await app.one('shop')).models ?? [];
  assert.equal(sheet.length, 1, `the sheet should name the native model alone: ${JSON.stringify(sheet)}`);
  await app.run('shop');
  await until('the routine finished', () => decided(d));
  // The native lane asked the key that stands first and never went on to the plan behind it.
  assert.equal(d.script.seen.length, 1, 'the native key was asked once');
  assert.equal(d.probe.sessions.length, 0, 'the plan behind the key was never asked');
  assert.equal(markedOn(d, account), 0, 'no turn was reserved or marked on the plan');
});
