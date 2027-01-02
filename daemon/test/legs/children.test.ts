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

/** What the calls of this tool were refused with, each in one line. */
const refusedOf = async (x: DelegationTest, id: string, tool: string): Promise<string[]> =>
  (await x.results(id, tool)).filter((r) => r.error).map((r) => r.text);

test('legs.children: six in all, and a new leg begins no more of them', async (t) => {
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
  assert.deepEqual([x.run(id).state, x.run(id).leg], ['succeeded', 2]);
  const refused = await refusedOf(x, id, 'consult_bot');
  assert.equal(refused.length, 2, refused.join('\n'));
  for (const text of refused) assert.match(text, /^lease_limit: .*\(reason root_total\)/);
  assert.equal(x.runs("link = 'consult'").length, 6);
});

test('legs.children: parts that were begun in three legs count together, and the seventh is refused', async (t) => {
  // A part and a question are a turn and a call each: three of them to a leg, whose checkpoint comes after the sixth step.
  const x = await lab(t, 6);
  x.always('primary/child', () => says('Done.'));
  x.always('research/consult', () => says('It is so.'));
  x.playsWhen('primary', ASKS_CHECKPOINT, ...[1, 2, 3].map((n) => says(checkpoint(`Leg ${n} is over.`))));
  x.plays(
    'primary',
    ...[0, 1, 2, 3, 4, 5, 6].map((n) =>
      n % 2 === 0 ? consult('research', `Question ${n}?`) : spawn(`Part ${n}`, ['memory']),
    ),
    says('The last one I did myself.'),
  );
  x.always('primary', () => says('So.'));
  const id = await x.talk(x.chat(), 'Do it in parts.');
  await x.quiet();
  assert.equal(x.run(id).state, 'succeeded');
  const begun = x.runs("link IN ('spawn', 'consult')");
  const legOf = (step: string | undefined): number =>
    x.store.readTx((r) => Number(r.prepare('SELECT leg FROM steps WHERE id = ?').get([step ?? ''])?.['leg']));
  const perLeg = begun.map((r) => legOf(r.linkStep));
  assert.equal(begun.length, 6);
  assert.ok(new Set(perLeg).size > 1, `they were begun over several legs: ${perLeg.join()}`);
  for (const leg of new Set(perLeg)) assert.ok(perLeg.filter((l) => l === leg).length < 6);
  const refused = [...(await refusedOf(x, id, 'consult_bot')), ...(await refusedOf(x, id, 'spawn_task'))];
  assert.equal(refused.length, 1, refused.join('\n'));
  assert.match(refused[0] ?? '', /^lease_limit: .*\(reason root_total\)/);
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
