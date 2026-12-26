import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DelegationTest, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { ofTree, spent } from '../../src/engine/usage.ts';
import { calls, says } from '../support/loop-lab.ts';

/** A part of the daemon that says how much; no model does. */
function gives(
  x: DelegationTest,
  budgetMicro: number,
  isMeant: (title: string) => boolean = () => true,
): void {
  const { spawn: port, handoff: task } = x.port('delegation');
  const [begin, run] = [port.begin.bind(port), task.run.bind(task)];
  port.begin = (a, ctx) => begin(isMeant(a.title) ? { ...a, budgetMicro } : a, ctx);
  task.run = (a, ctx) => run(isMeant(a.title ?? '') ? { ...a, budgetMicro } : a, ctx);
}
const look = (n: number) => calls({ name: 'memory', args: { op: 'search', query: `number ${n}` } });

test('budget.slices: a part gets a quarter of what is left, at most half, and gives back what it has not used', async (t) => {
  const x = await delegationLab(t);
  gives(x, 90_000_000, (title) => title === 'B');
  x.plays('primary', spawn('A', ['memory']), spawn('B', ['memory']), says('Two.'));
  x.plays('primary/child', slowly(1_000, says('A.')), slowly(1_000, says('B.')));
  const root = await x.talk(x.chat(), 'Split it.');
  const [a, b] = x.runs("link = 'spawn'");
  assert.ok(a && b);
  const whole = x.run(root).budgetMicro;
  assert.ok(a.budgetMicro <= whole / 4 && a.budgetMicro > whole / 5, String(a.budgetMicro));
  const left = whole - a.budgetMicro;
  assert.ok(b.budgetMicro <= left / 2 && b.budgetMicro > left / 3, String(b.budgetMicro));
  const promised = x.store.readTx((r) => x.port('linkedRuns').left(r, root));
  await x.quiet();
  assert.ok(x.store.readTx((r) => x.port('linkedRuns').left(r, root)) > promised);
});

test('budget.slices: with two children the tree never passes the limit of its root, whoever asks for how much', async (t) => {
  const x = await delegationLab(t);
  gives(x, 90_000_000);
  for (const cents of [12, 20, 35]) {
    x.forget();
    x.limit('run', cents / 100);
    const most = (n: number) => spawn(`Part ${n}`, ['memory'], { tier: 'primary' });
    x.plays(
      'primary',
      most(1),
      most(2),
      look(1),
      look(2),
      look(3),
      says('So.'),
      look(4),
      look(5),
      says('So.'),
    );
    for (let n = 0; n < 2; n++)
      x.plays('primary/child', ...Array.from({ length: 12 }, (_, i) => look(i)), says('Done.'));
    const root = await x.talk(x.chat(), 'Split it.');
    await x.quiet();
    const cost = x.store.readTx((r) => spent(r, ofTree(root)));
    assert.ok(cost <= cents * 10_000, `${cents}: ${cost}`);
    assert.ok(cost > 0);
  }
});

test('budget.slices: a task has money of its own, and it counts as work that nobody watches', async (t) => {
  const x = await delegationLab(t);
  gives(x, 40_000, (title) => title === 'Small');
  x.plays('primary', handoff('research', { title: 'Small', body: 'Do it.' }), says('Given.'), says('So.'));
  x.plays('research/task', ...Array.from({ length: 20 }, (_, i) => look(i)), says('Done.'));
  const root = await x.talk(x.chat(), 'Give it away.');
  await x.quiet();
  const [run] = x.runs("link = 'handoff'");
  assert.equal(run?.state, 'out_of_budget');
  assert.equal(run.attended, false);
  assert.ok(run.spentMicro <= 40_000 && run.spentMicro > 0);
  assert.ok(x.run(root).spentMicro > 0);
  // The share of what nobody watches holds for it, and not for the talk.
  const asked = x.requests('research/task').length;
  x.limit('unattended_day', 0.001);
  x.forget();
  x.plays('primary', handoff('research', { body: 'Do it.' }), says('Given.'));
  const second = await x.talk(x.chat(), 'Give it away.');
  await x.quiet();
  assert.equal(x.run(second).state, 'succeeded');
  assert.equal(x.runs("link = 'handoff'").at(-1)?.state, 'out_of_budget');
  assert.equal(x.requests('research/task').length, asked, 'no model was asked');
});
