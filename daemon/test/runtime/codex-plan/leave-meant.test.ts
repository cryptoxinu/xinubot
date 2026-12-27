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
