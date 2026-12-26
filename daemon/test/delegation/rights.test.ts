import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Effect } from '@xinu/proto';
import { type KnownOperation, childTools, refusedTo } from '../../src/bots/delegation/rights.ts';
import { names } from '../../src/policy/settings.ts';
import { delegationLab, spawn } from '../support/delegation-lab.ts';
import { signed } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

/** The same row of numbers on every run. */
function numbers(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((s / 2_147_483_648) * below);
  };
}
/** What begins a run or hands one on, which nobody who was given work may do. */
const passesOn = (tool: string, operation: string): boolean =>
  ['consult_bot', 'spawn_task'].includes(tool) || (tool === 'task' && operation === 'handoff');
const EFFECTS: Effect[] = ['read', 'internal_write', 'external_effect'];

test('rights.intersection: a child has no tool that its parent, its bot or the request has not', () => {
  const next = numbers(7);
  const known: KnownOperation[] = [
    'mail',
    'files',
    'shell',
    'web',
    'task',
    'consult_bot',
    'spawn_task',
  ].flatMap((tool, i) =>
    ['read', 'write', 'handoff'].map((operation, j): KnownOperation => ({
      ...{ tool, operation },
      effect: i === 2 ? 'by_call' : (EFFECTS[j] ?? 'read'),
    })),
  );
  const all = [
    ...known.flatMap((k) => [k.tool, `${k.tool}.${k.operation}`]),
    'mcp:tickets',
    'mcp:notes:add',
    'nowhere',
  ];
  const some = (): string[] => all.filter(() => next(3) === 0);
  for (let round = 0; round < 2_000; round++) {
    const [asked, parent, bot] = [some(), next(5) === 0 ? null : some(), next(5) === 0 ? null : some()];
    const { tools, missing } = childTools({ asked, known, parent, bot });
    const has = (list: readonly string[] | null, tool: string, op: string): boolean =>
      list === null || names(list, tool, op);
    const run = { link: 'spawn', linkTools: tools, parentId: 'run_1' } as const;
    const calls = [
      ...known.flatMap(({ tool, operation, effect }) =>
        (effect === 'by_call' ? EFFECTS : [effect]).map((e) => ({ tool, operation, effect: e })),
      ),
      ...['mcp:tickets:create', 'mcp:notes:add', 'mcp:notes:drop'].map((tool) => ({
        ...{ tool, operation: 'call', effect: 'external_effect' as const },
      })),
    ];
    for (const call of calls) {
      if (refusedTo(run, call) !== null) continue;
      const { tool, operation, effect } = call;
      const told = JSON.stringify({ call, asked, parent, bot, tools });
      assert.ok(has(asked, tool, operation), told);
      if (effect === 'external_effect')
        assert.ok(has(parent, tool, operation) && has(bot, tool, operation), told);
      assert.ok(!passesOn(tool, operation), told);
    }
    // What was named and is not there is said, and not left out in silence.
    for (const name of asked)
      if (name === 'nowhere' || name.startsWith('spawn_task')) assert.ok(missing.includes(name));
  }

  // Two guards, each by itself: the child is not given it, and is refused it also when its list has it.
  const ways = known.filter((k) => passesOn(k.tool, k.operation));
  assert.equal(ways.length, 7);
  for (const { tool, operation } of ways) {
    const name = `${tool}.${operation}`;
    assert.deepEqual(
      childTools({ asked: [name], known, parent: null, bot: null }),
      { tools: [], missing: [name] },
      name,
    );
    const run = { link: 'spawn' as const, linkTools: [tool, name], parentId: 'run_1' };
    for (const effect of EFFECTS)
      assert.equal(refusedTo(run, { tool, operation, effect })?.reason, 'depth', `${name}, ${effect}`);
  }
});

test('rights.no_escalation: what a run gives away has no more rights than it has itself', async (t) => {
  const x = await delegationLab(t);
  x.tx((tx) => {
    const at = x.clock.now();
    signed(tx, { kind: 'bot_permission', key: 'primary.tools.allow', value: ['board', 'chatter'], at });
    signed(tx, { kind: 'bot_permission', key: 'research.tools.allow', value: ['board'], at });
  });
  const write = calls({ name: 'board', args: { op: 'write', text: 'by the bot' } });
  // Whoever gives it away writes itself, first with the word of the owner for this task, and then the child wants to.
  x.plays('primary', write, spawn('A part', ['board']), says('Started.'), says('It wants to write.'));
  x.plays(
    'primary/child',
    calls({ name: 'vault', args: { op: 'read' } }),
    calls({ name: 'board', args: { op: 'write', text: 'by the child' } }),
    says('Written.'),
  );
  const id = await x.talk(x.chat(), 'Write it on the board.');
  const [own] = x.asks();
  assert.equal(own?.runId, id);
  x.decide(own.id, 'task');
  await x.quiet();
  assert.equal(x.outside.board.ran.length, 1);
  const [child] = x.runs("link = 'spawn'");
  assert.ok(child);
  const [refused] = await x.results(child.id, 'vault');
  assert.match(refused?.text ?? '', /^policy_blocked: .*\(reason child_tools\)/);
  // The word for the task of the one above is not one for it. Its card says who asks, and for whom.
  const [asks] = x.asks();
  assert.equal(asks?.runId, child.id);
  assert.equal(x.run(child.id).state, 'needs_owner');
  const summary = JSON.stringify(x.cards('approval').at(-1)?.body);
  assert.ok(summary.includes(`Asked by primary (${child.id}), for primary (${id})`), summary);
  assert.ok(summary.includes(id));

  x.forget();
  // No argument names what the engine alone says, and what the other bot has not got is not to be had.
  const more = { title: 'B', instructions: 'Do it.' };
  const forged = [
    { mode: 'run_everything' },
    { space: 'personal' },
    { labels: {} },
    { attended: true },
    { parentId: 'x' },
  ];
  // In two talks, as five failures in a row end a run.
  for (const some of [forged.slice(0, 4), forged.slice(4)]) {
    x.plays(
      'primary',
      calls(
        ...some.map((f) => ({ name: 'spawn_task', args: { op: 'spawn', ...more, tools: ['board'], ...f } })),
      ),
      says('No.'),
    );
    const refused = (await x.results(await x.talk(x.chat(), 'Try it.'))).map((r) => r.text);
    assert.deepEqual(
      refused,
      some.map(
        (f) =>
          `invalid_argument: spawn_task.spawn: the arguments: there is no field "${Object.keys(f).join()}"`,
      ),
    );
    x.forget();
  }
  x.plays('primary', spawn('C', ['chatter'], { bot: 'research' }), says('No.'));
  const third = await x.talk(x.chat(), 'Try that.');
  assert.match(
    (await x.results(third))[0]?.text ?? '',
    /^policy_blocked: not to be had for this work: chatter/,
  );
  assert.equal(x.runs("link = 'spawn'").length, 1);

  // Who may do everything unasked gives that to nobody.
  x.tx((tx) => {
    for (const key of ['primary.mode', 'research.mode'])
      signed(tx, { kind: 'bot_permission', key, value: 'run_everything', at: x.clock.now() });
  });
  x.forget();
  x.plays('primary', spawn('D', ['board'], { bot: 'research' }), says('Started.'));
  x.plays('research/child', calls({ name: 'board', args: { op: 'write', text: 'unasked' } }));
  const fourth = await x.talk(x.chat(), 'Go on.');
  await x.quiet();
  assert.equal(x.run(fourth).mode, 'run_everything');
  const [last] = x.runs(`parent_id = '${fourth}'`);
  assert.deepEqual([last?.mode, last?.state], ['ask', 'needs_owner']);
  assert.equal(x.outside.board.ran.length, 1);
});
