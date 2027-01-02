import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { isActive } from '../../src/engine/rows.ts';
import { consult, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

/** All three ways, by name and through `tool_call`. */
const WAYS: { name: string; operation: string; args: JsonObject }[] = [
  { name: 'consult_bot', operation: 'consult', args: { bot: 'third', question: 'Do you know?' } },
  {
    name: 'spawn_task',
    operation: 'spawn',
    args: { title: 'More', instructions: 'Do more.', tools: ['memory.search'] },
  },
  { name: 'task', operation: 'handoff', args: { bot: 'third', body: 'Do it.' } },
];
/** With one good call among them, as five failures in a row end a run. */
const forged = () => [
  ...WAYS.map(({ name, operation, args }) => ({ name, args: { op: operation, ...args } })),
  { name: 'memory', args: { op: 'search', query: 'launch' } },
  ...WAYS.map(({ name, operation, args }) => ({
    name: 'tool_call',
    args: { op: 'call', name, operation, args },
  })),
];

test('limits.depth_and_cycle: whoever was asked, split off or given something passes nothing on', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], third: ['work'] } });
  const all = calls(...forged());
  x.plays(
    'primary',
    consult('research', 'Do you know?'),
    spawn('A part', ['memory', 'task', 'spawn_task']),
    says('Not all of it is to be had.'),
  );
  x.plays('research/consult', all, says('I do not.'));
  await x.talk(x.chat(), 'Find out.');
  await x.quiet();

  x.plays('primary', spawn('A part', ['memory', 'task']), says('Started.'), says('Done.'));
  x.plays('primary/child', all, says('Nothing more.'));
  await x.talk(x.chat(), 'Split it.');
  await x.quiet();

  x.plays('primary', handoff('research', { body: 'Do it.' }), says('Given.'), says('It is done.'));
  x.plays('research/task', all, says('Done.'));
  await x.talk(x.chat(), 'Hand it on.');
  await x.quiet();

  for (const link of ['consult', 'spawn', 'handoff']) {
    const [run] = x.runs(`link = '${link}'`);
    assert.ok(run, link);
    const got = (await x.results(run.id)).filter((_, i) => i !== 3);
    assert.equal(got.length, 6, link);
    for (const g of got) {
      assert.match(g.text, /^policy_blocked: .*\(reason depth\)/, link);
      assert.ok(g.error);
    }
  }
  assert.equal(x.runs("link IN ('consult', 'spawn', 'handoff')").length, 3, 'and none more');
  const [first] = x.runs('link IS NULL');
  const refused = (await x.results(first?.id ?? ''))[1];
  assert.match(refused?.text ?? '', /policy_blocked: not to be had for this work: spawn_task/);
});

test('limits.depth_and_cycle: no bot asks itself, one of another space or one that is put away', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], third: ['work'], home: ['personal'] } });
  await x.route('POST /bots/{slug}/archive', { slug: 'third' }, { archived: true });
  const to = (bot: string) =>
    WAYS.map(({ name, operation, args }) => ({ name, args: { op: operation, ...args, bot } }));
  x.plays(
    'primary',
    ...['third', 'home', 'nobody', 'primary'].map((bot) =>
      calls(...to(bot), { name: 'memory', args: { op: 'search', query: bot } }),
    ),
    says('None of them.'),
    says('Done.'),
  );
  x.plays('primary/child', says('I am allowed.'));
  const id = await x.talk(x.chat(), 'Ask them all.');
  await x.quiet();
  const got = (await x.results(id)).filter((_, i) => i % 4 !== 3).map((r) => r.text.split('\n')[0] ?? '');
  for (const text of got.slice(0, 3)) assert.match(text, /^conflict: .*\(reason archived\)/);
  for (const text of got.slice(3, 6)) assert.match(text, /^policy_blocked: .*\(reason space\)/);
  for (const text of got.slice(6, 9))
    assert.match(text, /^invalid_argument: there is no bot nobody; here are: /);
  assert.match(got[9] ?? '', /^policy_blocked: .*\(reason cycle\)/);
  assert.match(got[10] ?? '', /childRunId/, 'a part of its own work is no circle');
  assert.match(got[11] ?? '', /^policy_blocked: .*\(reason cycle\)/);
});

test('limits.names: a bot that does not exist brings the names of its own space, and none of another one', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], lawyer: ['personal'] } });
  const ask = (more: JsonObject) => handoff('nobody', { body: 'Do it.', ...more });
  x.plays('research', ask({ space: 'personal' }), ask({}), says('So.'));
  const id = await x.talk(x.chat({ bot: 'research' }), 'Give it away.');
  const [there, here] = (await x.results(id)).map((r) => r.text);
  assert.match(there ?? '', /^invalid_argument: there is no bot nobody in personal/);
  assert.doesNotMatch(there ?? '', /lawyer|primary/);
  assert.match(here ?? '', /^invalid_argument: there is no bot nobody; here are: .*research/);
  assert.doesNotMatch(here ?? '', /lawyer/);
});

test('limits.children: ten at once give three, a place comes back, and the seventh of a root is refused for good', async (t) => {
  const x = await delegationLab(t);
  const one = (n: number) => ({
    name: 'spawn_task',
    args: { op: 'spawn', title: `Part ${n}`, instructions: `Do part ${n}.`, tools: ['memory.search'] },
  });
  const ten = calls(...Array.from({ length: 10 }, (_, n) => one(n)));
  x.plays('primary', ten, says('Three have started.'));
  x.plays('primary/child', ...['One.', 'Two.', 'Three.'].map((said) => slowly(10_000, says(said))));
  const thread = x.chat();
  const id = await x.talk(thread, 'Do ten things.');
  const got = await x.results(id);
  const refused = got.filter((r) => r.error);
  assert.deepEqual([got.length, refused.length], [10, 7]);
  const ids = x.runs("link = 'spawn'").map((r) => r.id);
  assert.equal(ids.length, 3);
  for (const r of refused) {
    assert.match(r.text, /^lease_limit: 3 are at work for you already/);
    for (const child of ids) assert.ok(r.text.includes(child));
  }
  // Each news of a child goes on with the same work, and may begin another one.
  let over = false;
  const goOn = (): Turn => {
    const begun = x.runs("link = 'spawn'");
    if (over || begun.filter((r) => isActive(r.state)).length === 3) return says('They are at work.');
    over = begun.length === 6;
    return calls(one(begun.length + 1));
  };
  x.plays('primary', ...Array.from({ length: 30 }, () => goOn));
  x.plays('primary/child', ...Array.from({ length: 10 }, () => slowly(10_000, says('Done.'))));
  await soon(x, 'six have begun', () => x.runs("link = 'spawn'").length === 6);
  await x.crash();
  await soon(x, 'a seventh is asked for', () => over);
  await x.quiet();
  assert.equal(x.runs("link = 'spawn'").length, 6);
  const all = await Promise.all(x.runs(`root_id = '${id}'`).map((r) => x.results(r.id)));
  assert.ok(
    all.flat().some((r) => /^lease_limit: .*\(reason root_total\)$/.test(r.text)),
    all
      .flat()
      .map((r) => r.text)
      .join('\n'),
  );
  assert.deepEqual(
    x.runs("link = 'spawn'").map((r) => r.rootId),
    Array.from({ length: 6 }, () => id),
  );
});
