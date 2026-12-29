/**
 * A2 (R-637): a leave scoped to one automation (work `<bot>/<slug>`) must not outlive the automation it was signed for.
 * It ends when the automation is removed, when its file is gone, and when a bot replaces it with a free edit of its own
 * (which the owner never signed); an owner-made edit keeps it, and a blanket `all` leave is never touched. Proven through
 * the WHOLE daemon, so the real hook (`agentLoopModule` wires `automations.onEnded` to `planLeaves.endForAutomation`) is
 * the thing under test, not a stand-in.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import type { Versions } from '../../../src/scheduler/versions.ts';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { answers, planDaemon, planSignIn } from '../../support/plan-daemon.ts';
import type { PlanDaemon } from '../../support/plan-daemon.ts';

/** `ended_by` of the live-or-latest leave of this scope, or `undefined` for a leave still live (ended_at IS NULL). */
const endedBy = (d: PlanDaemon, account: string, work: string): string | undefined => {
  const row = d.rows(
    'SELECT ended_at AS at, ended_by AS by FROM plan_leaves WHERE account_id = ? AND work = ? ORDER BY rowid DESC LIMIT 1',
    account,
    work,
  )[0];
  return row === undefined || row['at'] === null ? undefined : String(row['by']);
};
const versionsOf = (d: PlanDaemon): Versions => d.host.port('automations') as Versions;
/** A free automation a bot thought up itself (a script, so it needs no model and no signature). */
const botFrom = { bot: 'primary', by: 'bot', labels: NO_LABELS, given: [] } as const;

test('leave_automation.removed: removing an automation ends its leave and leaves a blanket leave alone', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')]);
  await d.host.need('scheduler');
  const account = planSignIn(d);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  const app = automationApp(d.phone);
  await app.on(automation({ slug: 'shop', prompt: 'Look at the shop.', why: WHY }));
  leaves.grant({ account, work: 'primary/shop', turnsPerDay: 5 });
  leaves.grant({ account, work: 'all', turnsPerDay: 5 });
  assert.equal(endedBy(d, account, 'primary/shop'), undefined, 'the automation leave is live before removal');

  d.store.tx((tx) => versionsOf(d).remove(tx, { bot: 'primary', slug: 'shop' }, { ...botFrom, by: 'owner' }));

  assert.equal(endedBy(d, account, 'primary/shop'), 'owner', 'removing the automation ended its leave');
  assert.equal(endedBy(d, account, 'all'), undefined, 'the owner’s blanket leave is untouched');
});

test('leave_automation.bot_edit: a bot’s own free edit of its automation pauses the leave; the owner’s edit keeps it', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')]);
  await d.host.need('scheduler');
  const account = planSignIn(d);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  // Two automations a bot made itself, each with a leave the owner signed for exactly that work.
  for (const slug of ['note', 'keep'])
    d.store.tx((tx) => versionsOf(d).propose(tx, automation({ slug }), botFrom));
  leaves.grant({ account, work: 'primary/note', turnsPerDay: 5 });
  leaves.grant({ account, work: 'primary/keep', turnsPerDay: 5 });

  // The bot replaces `note` under the same slug with a free edit of its own: the leave the owner signed does not carry.
  d.store.tx((tx) => versionsOf(d).propose(tx, automation({ slug: 'note', name: 'Note, redone' }), botFrom));
  // The OWNER edits `keep` himself: his word keeps the leave.
  d.store.tx((tx) =>
    versionsOf(d).propose(tx, automation({ slug: 'keep', name: 'Keep, by the owner' }), {
      ...botFrom,
      by: 'owner',
    }),
  );

  assert.equal(endedBy(d, account, 'primary/note'), 'owner', 'the bot’s own free edit paused the leave');
  assert.equal(endedBy(d, account, 'primary/keep'), undefined, 'the owner’s own edit kept the leave');
});

test('leave_automation.scope: ending one automation’s leave touches no other scope', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')]);
  const account = planSignIn(d);
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  for (const work of ['primary/shop', 'all', 'primary/other'])
    leaves.grant({ account, work, turnsPerDay: 5 });

  d.store.tx((tx) => leaves.endForAutomation(tx, 'primary', 'shop'));

  assert.equal(endedBy(d, account, 'primary/shop'), 'owner', 'the named automation’s leave ended');
  assert.equal(endedBy(d, account, 'all'), undefined, 'the blanket leave is live');
  assert.equal(endedBy(d, account, 'primary/other'), undefined, 'another automation’s leave is live');
});
