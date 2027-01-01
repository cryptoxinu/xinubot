import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { loginEnded } from '../../../src/runtime/claude-plan/billing.ts';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { type PlanDaemon, answers, planDaemon, planSignIn } from '../../support/plan-daemon.ts';
import { until } from '../../support/model-lab.ts';
import { accountId } from '../../support/sign-in.ts';
import { MAKES_ADA, SECOND, madeAda, threadOf } from '../../support/two-models.ts';
import type { WholeDaemon } from '../../support/whole-daemon.ts';

// A bot that is kept to the plan of the owner (R-736). Beside it stands a model that is paid by the request and that the
// space may use, so that a bot that went there would be seen.

const keep = (d: WholeDaemon, body: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/models/agent', { bot: 'primary', ...body });
const lastWords = (d: WholeDaemon): string =>
  String(d.rows('SELECT blocks FROM messages ORDER BY n DESC LIMIT 1')[0]?.['blocks']);

test('kept.plan: a bot that is kept to a plan answers on it, and says so when the plan is signed out', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], { force: false, signIns: [SECOND] });
  const account = planSignIn(d);
  await keep(d, { only: { profile: account } });
  assert.equal(await d.ask(await d.thread(), 'Hello'), 'succeeded', d.lines.slice(-10).join(''));
  assert.match(lastWords(d), /From the plan\./);
  const { length } = d.probe.sessions;

  d.store.tx((tx) => loginEnded(tx, account, { had: true, now: d.host.clock.now() }));
  assert.equal(await d.ask(await d.thread(), 'Hello again'), 'failed');
  assert.match(lastWords(d), /This bot uses only .*, which needs a new sign-in/);
  assert.match(lastWords(d), /Nobody else was asked/);
  assert.equal(d.probe.sessions.length, length, 'the plan was not asked');
  assert.deepEqual(d.script.seen, [], 'and neither was the one that costs money');
});

test('kept.plan: a part that such a bot would hand on is refused at once without a leave, and begins with one', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], { force: false, signIns: [SECOND] });
  const account = planSignIn(d);
  await keep(d, { only: { profile: account } });
  const runId = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-10).join(''));
  const pick = () =>
    d.host.port('pickModels')('background', {
      ...{ bot: 'primary', space: 'personal', threadId: '', below: runId },
    });
  const without = await pick();
  assert.deepEqual(without.chain, [], 'nobody is asked in its place');
  assert.match(without.why ?? '', /nothing that you have signed lets this work use it without you/);
  new PlanLeaves({ store: () => d.store, clock: d.host.clock }).grant({
    ...{ account, work: 'all', turnsPerDay: 10 },
  });
  const covered = await pick();
  assert.deepEqual(
    covered.chain.map((r) => r.profile),
    [account],
  );
});

/** What the plans were asked so far, by whichever sign-in. */
const sent = (d: PlanDaemon): number => d.probe.sessions.flatMap((s) => s.pushed).length;
/** A part of the work of this run that Ada does in a talk of its own. Gives how it ended. */
async function partOfAda(d: PlanDaemon, from: string, stepId: string): Promise<Record<string, unknown>> {
  const threadId = await threadOf(d, 'ada');
  const id = d.store.tx((tx) => {
    const runId = d.host.port('linkedRuns').begin(tx, {
      ...{ link: 'spawn', from, stepId, threadId, bot: 'ada' },
      ...{ space: 'personal', mode: 'ask', attended: false, budgetMicro: 1_000_000, answers: 'call' },
    });
    const blocks = [{ type: 'text' as const, text: 'Do the part.' }];
    tx.putMessage({ role: 'peer', source: 'bot', origin: 'agent', threadId, runId, blocks });
    return runId;
  });
  d.host.port('engine').notify(threadId);
  const now = (): Record<string, unknown> =>
    d.rows('SELECT state, state_reason AS reason FROM runs WHERE id = ?', id)[0] ?? {};
  await until('the part has ended', () => !['queued', 'running'].includes(String(now()['state'])), 20_000);
  return now();
}

test('kept.plan: a part goes to no other plan that its bot is given while its talk is loaded', async (t) => {
  const d = await planDaemon(t, [answers('From the plan.')], {
    ...{ force: false, signIns: [SECOND], native: MAKES_ADA },
  });
  await d.host.need('bots');
  await madeAda(d);
  const mine = planSignIn(d);
  const other = planSignIn(d, { account: accountId('B'), slug: 'other', model: 'second' });
  const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
  for (const account of [mine, other]) leaves.grant({ account, work: 'all', turnsPerDay: 10 });
  for (const bot of ['primary', 'ada']) await keep(d, { bot, only: { profile: mine } });
  const root = (await d.phone.send(await d.thread(), 'Hello'))['runId'] as string;
  assert.equal(await d.settled(root), 'succeeded', d.lines.slice(-10).join(''));

  // Its model is chosen by then, and the plans are looked at once more when its talk is there.
  const sources = d.host.port('promptSources');
  const indexes = sources.indexes.bind(sources);
  let meanwhile: JsonObject | null = null;
  sources.indexes = async (bot, space) => {
    const only = meanwhile;
    if (bot === 'ada' && only !== null) {
      meanwhile = null;
      await keep(d, { bot, only });
    }
    return indexes(bot, space);
  };
  const [before, asked] = [sent(d), d.script.seen.length];
  meanwhile = { profile: other };
  const refused = await partOfAda(d, root, 'stp_of_the_first');
  assert.equal(meanwhile, null, 'Ada was given the other one while the part began');
  assert.deepEqual([refused['state'], refused['reason']], ['failed', 'provider_not_allowed']);
  assert.equal(sent(d), before, 'no plan was asked');

  // Another model of the same plan, or the same, is still of the agent that the work is kept to.
  await keep(d, { bot: 'ada', only: { profile: mine } });
  meanwhile = { profile: mine, provider: 'fake', model: 'main' };
  const done = await partOfAda(d, root, 'stp_of_the_second');
  assert.equal(meanwhile, null);
  assert.equal(done['state'], 'succeeded', d.lines.slice(-10).join(''));
  assert.equal(sent(d), before + 1);
  assert.equal(d.script.seen.length, asked, 'and nothing was paid by the request');
});
