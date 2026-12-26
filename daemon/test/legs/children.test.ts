import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { legsOf } from '../../src/engine/legs.ts';
import { isActive } from '../../src/engine/rows.ts';
import { ASKS_CHECKPOINT, checkpoint, shortLegs } from '../support/checkpoints.ts';
import { type DelegationTest, consult, delegationLab, slowly, spawn } from '../support/delegation-lab.ts';
import { rest, soon } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

let looks = 0;
/** A step that is like no other. */
const look = (): Turn => calls({ name: 'memory', args: { op: 'search', query: `page ${++looks}` } });
const lab = (t: TestContext, stepLimit: number): Promise<DelegationTest> =>
  delegationLab(t, {
    modules: [fakeModule('short-legs', { core: true, wire: (h) => shortLegs(h, stepLimit) })],
  });
const legs = (x: DelegationTest, id: string) => x.store.readTx((r) => legsOf(r, id));

test('legs.children: six for each leg, and a new leg may begin as many again', async (t) => {
  // A question to another bot is a turn and a call: seven of them, one of which is refused, and one look.
  const x = await lab(t, 16);
  x.always('research/consult', () => says('It is so.'));
  x.playsWhen('primary', ASKS_CHECKPOINT, says(checkpoint('Six questions are answered.')));
  x.plays(
    'primary',
    ...Array.from({ length: 7 }, (_, n) => consult('research', `Question ${n}?`)),
    look(),
    consult('research', 'Question 8?'),
    says('All is answered.'),
  );
  const id = await x.talk(x.chat(), 'Ask them eight things.');
  await x.quiet();
  assert.equal(x.run(id).state, 'succeeded');
  const got = await x.results(id, 'consult_bot');
  const refused = got.filter((r) => r.error).map((r) => r.text);
  assert.equal(refused.length, 1, refused.join('\n'));
  assert.match(refused[0] ?? '', /^lease_limit: .*\(reason leg_total\)/);
  assert.equal(x.runs("link = 'consult'").length, 7);
  assert.equal(x.run(id).leg, 2);
});

test('legs.children: a boundary cancels none, the checkpoint names them, and a stop ends them all', async (t) => {
  const x = await lab(t, 6);
  x.always('primary/child', () => slowly(600_000, says('Done.')));
  x.playsWhen('primary', ASKS_CHECKPOINT, says(checkpoint('Two parts are given away.')));
  x.plays('primary', spawn('A', ['memory']), spawn('B', ['memory']), look(), slowly(60_000, look()));
  const id = x.say(x.chat(), 'Do it in parts.');
  // Three turns, the checkpoint, and the first request of the next leg.
  await soon(x, 'the next leg is at work', () => x.requests('primary').length === 5);
  assert.equal(x.run(id).leg, 2);
  const children = (): string[] => x.runs("link = 'spawn'").map((r) => r.state);
  assert.deepEqual(children(), ['running', 'running']);
  const [opening] = x.requests('primary').slice(-1);
  for (const child of x.runs("link = 'spawn'"))
    assert.ok(opening?.includes(`part of the work for primary (${child.id}): still at work`), opening);
  x.e.cancel(id, 'owner');
  await soon(x, 'all of it is over', () => !x.runs('1').some((r) => isActive(r.state)));
  assert.deepEqual(children(), ['cancelled', 'cancelled']);
  await rest();
  assert.equal(legs(x, id).length, 2);
});

test('legs.child_one_leg: a child at its limit ends with what it has, and the work goes on', async (t) => {
  const x = await lab(t, 6);
  x.always('research/consult', () => look());
  x.playsWhen('primary', ASKS_CHECKPOINT, says(checkpoint('One question was asked.')));
  x.plays('primary', consult('research', 'Is it?'), look(), look(), says('I looked myself.'));
  const id = await x.talk(x.chat(), 'Find out.');
  await x.quiet();
  const [child] = x.runs("link = 'consult'");
  assert.deepEqual([child?.leg, child?.state, child?.stateReason], [undefined, 'failed', 'step_limit']);
  assert.deepEqual([x.run(id).state, x.run(id).leg], ['succeeded', 2]);
  assert.equal(legs(x, child?.id ?? '').length, 0);
  assert.equal(x.events('run.leg').filter((e) => e['runId'] === child?.id).length, 0);
});
