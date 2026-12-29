/**
 * R-637 point 14, end to end: when the vendor refuses the plan mid-turn (paid overage is in use), the leave that let a
 * routine run unattended on it is taken back, and the owner is told once. Proven against the real request path — a
 * leave-covered routine reaches the plan, and the plan's own overage frame lapses it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { until } from '../../support/model-lab.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { planDaemon, planSignIn, resultOk } from '../../support/plan-daemon.ts';
import type { PlanDaemon, Step } from '../../support/plan-daemon.ts';
import type { SdkMessage } from '../../../src/runtime/claude-plan/transport.ts';

/** The plan answers that paid overage is already being spent, so the plan could spend real dollars (LN-23). */
const overage: Step = () =>
  Promise.resolve([
    { type: 'rate_limit_event', rate_limit_info: { isUsingOverage: true } } as SdkMessage,
    resultOk(),
  ]);

const endedBy = (d: PlanDaemon, account: string): unknown =>
  d.rows('SELECT ended_by AS by FROM plan_leaves WHERE account_id = ?', account)[0]?.['by'];

const stoppedCards = (d: PlanDaemon, account: string): number =>
  d.rows(
    "SELECT 1 FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    `plan_leave_stopped:${account}`,
  ).length;

test('leave_ends.vendor: the vendor refusing the plan takes the leave back and tells the owner once', async (t) => {
  const d = await planDaemon(t, [overage], { force: false });
  await d.host.need('scheduler');
  const account = planSignIn(d);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    account,
    work: 'all',
    turnsPerDay: 10,
  });
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY }));
  await app.run('shop');
  await until('the leave is taken back', () => endedBy(d, account) != null, 40_000);
  assert.equal(
    endedBy(d, account),
    'vendor',
    `the vendor refusal ended the leave: ${d.lines.slice(-10).join('')}`,
  );
  assert.equal(stoppedCards(d, account), 1, 'the owner is told once, and only once');
});
