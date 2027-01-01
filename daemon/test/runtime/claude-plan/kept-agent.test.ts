import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { loginEnded } from '../../../src/runtime/claude-plan/billing.ts';
import { PlanLeaves } from '../../../src/runtime/plan-leaves.ts';
import { answers, planDaemon, planSignIn } from '../../support/plan-daemon.ts';
import { SECOND } from '../../support/two-models.ts';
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
