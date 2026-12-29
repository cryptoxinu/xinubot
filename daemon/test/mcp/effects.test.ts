import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { LeaseLost } from '../../src/engine/types.ts';
import { NeverBegun } from '../../src/tools/limits.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { PUBLIC } from '../support/fake-network.ts';
import { type Answer, redirect } from '../support/fixture-web.ts';
import { type FakeServer, fakeServer, said } from '../fakes/mcp-server.ts';
import { type McpTest, mcpStart, withTool, words } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const schema = {
  type: 'object',
  properties: { title: { type: 'string' }, n: { type: 'integer' } },
  required: ['title'],
  additionalProperties: false,
};
/** A server with one tool that makes something, signed and not set. */
async function lab(t: Parameters<typeof mcpStart>[0], run?: (args: JsonObject) => JsonObject | Answer) {
  const x = await mcpStart(t);
  const tool = { name: 'make_task', description: 'Makes a task', inputSchema: schema, ...(run && { run }) };
  const s = fakeServer(x.web, { tools: [tool] });
  const id = await x.ready(s);
  return { x, s, id, w: await x.atWork() };
}
const make = 'mcp:tasks:make_task';

test('tools.unset: a tool that nobody has set asks as anything outside does, and sends what was allowed', async (t) => {
  const { x, s, w, id } = await lab(t);
  const asked = await x.call(w, make, { title: 'Buy paint' });
  assert.equal(s.calls.length, 0);
  const action = x.actionOf(asked);
  assert.equal(action.state, 'proposed');
  const { body } = x.card(action.id);
  assert.ok(body.choices.includes('always') && body.choices.includes('task'), JSON.stringify(body.choices));
  assert.match(JSON.stringify(body), /Buy paint/);
  const { digest } = x.mcp(id).tools?.list[0] ?? {};
  assert.deepEqual(action.target, {
    ...{ account: id, server: 'tasks', issuer: '', resource: '', tool: 'make_task', toolDigest: digest },
    ...{ label: 'tasks', host: 'a.example.com' },
  });
  const done = await x.answer(w, asked);
  assert.equal(done.isError, false, words(done));
  assert.match(words(done), /make_task is done/);
  assert.deepEqual(s.calls[0]?.args, { title: 'Buy paint' });
  assert.equal(x.action(action.id).state, 'confirmed');
  assert.equal(x.action(action.id).receiptLevel, 'submitted');
});

test('tools.unset: one that the owner set to ask each time offers nothing that lasts', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { tools: [{ name: 'make_task' }] });
  await x.ready(s, { change: withTool('make_task', { setting: 'always_ask' }) });
  const w = await x.atWork();
  const { body } = x.card(x.actionOf(await x.call(w, make)).id);
  assert.ok(!body.choices.includes('always') && !body.choices.includes('task'), JSON.stringify(body.choices));
});

test('arguments that do not fit the signed schema reach neither the owner nor the server', async (t) => {
  const { x, s, w } = await lab(t);
  for (const args of [{}, { title: 7 }, { title: 'a', more: true }]) {
    const c = await x.call(w, make, args);
    assert.equal(c.code, 'invalid_argument', words(c));
  }
  assert.equal(s.calls.length, 0);
  assert.deepEqual(x.cards('approval'), []);
});

const ends: [string, () => JsonObject | Answer, string, boolean][] = [
  ['an error of the tool', () => ({ ...said('no'), isError: true }), 'unconfirmed', true],
  ['a line that is cut', () => ({ stall: 'cut' }), 'unconfirmed', true],
  [
    'an answer that cannot be read',
    () => ({ status: 200, type: 'application/json', body: '{{' }),
    'unconfirmed',
    true,
  ],
  ['a server that breaks', () => ({ status: 500 }), 'unconfirmed', true],
  ['a look at the new thing elsewhere', () => redirect('/items/7', 303), 'unconfirmed', true],
  ['a way to another host', () => redirect('https://b.example.com/mcp', 302), 'unconfirmed', true],
  [
    'a way to another host for the same',
    () => redirect('https://b.example.com/mcp', 307),
    'unconfirmed',
    true,
  ],
  ['an error that is a word', () => ({ ...said('no'), isError: 'true' }), 'unconfirmed', true],
  ['content that is no list', () => ({ content: 'failed' }), 'unconfirmed', true],
  ['arguments that the server refuses', () => ({ error: { code: -32602, message: 'bad' } }), 'failed', false],
  ['a tool that is gone', () => ({ error: { code: -32601, message: 'none' } }), 'failed', false],
];
for (const [what, run, state, isOpen] of ends)
  test(`effects.once: ${what} is ${state}, and there is no second call`, async (t) => {
    const { x, s, w } = await lab(t, run);
    const asked = await x.call(w, make, { title: 'Once' });
    const { id } = x.actionOf(asked);
    // Nobody works on with what may have been done: the run ends, and the owner is told.
    if (isOpen) await assert.rejects(x.answer(w, asked), LeaseLost);
    else assert.match(words(await x.answer(w, asked)), /[Nn]othing was done/);
    assert.equal(x.action(id).state, state);
    if (isOpen) assert.match(JSON.stringify(x.cards('notice')), /outcome_unknown/);
    await x.clock.advance(60 * 60_000);
    assert.equal(s.calls.length, 1);
  });

/** The calls that came to any address of the web. */
const posted = (x: McpTest): string[] =>
  x.web.asked.filter((a) => a.body.includes('"tools/call"')).map((a) => a.path);
for (const status of [307, 308])
  for (const [what, first, paths] of [
    ['to no address', { status }, ['/mcp']],
    ['to its own address', redirect('/mcp', status), ['/mcp']],
    ['to its own address with a mark', redirect('#again', status), ['/mcp']],
    ['in a circle', redirect('/other', status), ['/mcp', '/other']],
  ] as const)
    test(`effects.once: a ${status} ${what} has no address asked twice`, async (t) => {
      const { x, w } = await lab(t, () => first);
      x.web.set('a.example.com/other', () => redirect('/mcp', status));
      const asked = await x.call(w, make, { title: 'Once' });
      await assert.rejects(x.answer(w, asked), LeaseLost);
      assert.deepEqual(posted(x), paths);
      assert.equal(x.action(x.actionOf(asked).id).state, 'unconfirmed');
      assert.match(JSON.stringify(x.cards('notice')), /outcome_unknown/);
    });

test('answers.long: the file that a long answer names is one that the file reader opens', async (t) => {
  const lines = Array.from({ length: 2_000 }, (_, i) => `Line ${i} of the list.`);
  const { x, w } = await lab(t, () => said(lines.join('\n')));
  const text = words(await x.answer(w, await x.call(w, make, { title: 'All of them' })));
  assert.ok(!text.includes(lines.at(-1) ?? ''), 'it is cut');
  const path = /The whole text is the file (\S+)\.\]/.exec(text)?.[1] ?? assert.fail(text.slice(-300));
  const read = await x.call(w, 'files', { path, offset: lines.length - 1 }, 'read');
  assert.equal(read.isError, false, words(read));
  assert.ok(words(read).includes(lines.at(-1) ?? ''), words(read).slice(-300));
  assert.equal(read.labels?.untrusted, true);
});

test('effects.once: a server that moved to another address of its own does it once, and it is told as done', async (t) => {
  const x = await mcpStart(t);
  const tools = [{ name: 'make_task', description: 'Makes a task', inputSchema: schema }];
  const s = fakeServer(x.web, { path: '/mcp/', tools });
  x.web.set('a.example.com/mcp', () => redirect('/mcp/', 307));
  s.url = x.web.url('a.example.com', '/mcp');
  await x.ready(s);
  const w = await x.atWork();
  const asked = await x.call(w, make, { title: 'Once' });
  const done = await x.answer(w, asked);
  assert.match(words(done), /make_task is done/);
  assert.equal(x.action(x.actionOf(asked).id).state, 'confirmed');
  assert.deepEqual([posted(x), s.calls.length], [['/mcp', '/mcp/'], 1]);
});

test('effects.once: what one address got and the next could not get may have been done', async (t) => {
  let gone = (): void => undefined;
  const { x, w } = await lab(t, () => {
    gone();
    return redirect('/other', 307);
  });
  gone = () => void x.web.net.places.delete(PUBLIC.a);
  const asked = await x.call(w, make, { title: 'Once' });
  await assert.rejects(x.answer(w, asked), LeaseLost);
  assert.deepEqual(posted(x), ['/mcp']);
  assert.equal(x.action(x.actionOf(asked).id).state, 'unconfirmed');
  assert.match(JSON.stringify(x.cards('notice')), /outcome_unknown/);
});

test('effects.once: a conversation that the server forgot is begun again for a reading, and never for an act', async (t) => {
  const x = await mcpStart(t);
  const s = fakeServer(x.web, { era: 'legacy', tools: [{ name: 'find_tasks' }, { name: 'make_task' }] });
  s.session = 'one';
  await x.ready(s, { change: withTool('find_tasks', { effect: 'read' }) });
  const read = async (): Promise<void> => {
    const v = await x.atWork({ thread: x.thread() });
    assert.match(words(await x.call(v, 'mcp:tasks:find_tasks')), /is done/);
    await v.end();
  };
  const acts = () => s.messages.filter((m) => m.method === 'tools/call' && m.params['name'] === 'make_task');
  const w = await x.atWork();
  const asked = await x.call(w, make);
  await read();
  s.session = 'two';
  await read();
  s.session = 'three';
  await assert.rejects(x.answer(w, asked), LeaseLost);
  assert.equal(x.action(x.actionOf(asked).id).state, 'unconfirmed');
  assert.equal(acts().length, 1);
  await read();
  assert.equal(acts().length, 1);
});

test('effects.once: a server that cannot be reached got nothing, so the action has failed', async (t) => {
  const { x, s, w } = await lab(t);
  const asked = await x.call(w, make, { title: 'Later' });
  await x.clock.advance(6 * 60_000);
  s.instead = () => ({ status: 503 });
  const done = await x.answer(w, asked);
  assert.equal(x.action(x.actionOf(asked).id).state, 'failed', words(done));
  assert.equal(s.calls.length, 0);
});

test('effects.once: cancelling a pending approval supersedes it without sending', async (t) => {
  const { x, s, w } = await lab(t);
  const asked = await x.call(w, make, { title: 'Too late' });
  // The list is old by now, so it is asked for first.
  await x.clock.advance(6 * 60_000);
  s.before = (m) =>
    Promise.resolve(void (m['method'] === 'tools/list' && x.port('engine').cancel(w.run.id, 'owner')));
  await x.answer(w, asked).catch(() => null);
  assert.equal(s.calls.length, 0);
  assert.equal(x.actionOf(asked).state, 'superseded');
});

test('effects.once: a stop during tool discovery prevents the actual server call', async (t) => {
  const { x, s, w } = await lab(t);
  const stop = new AbortController();
  // In a dispatched effect the run stops immediately, while the request signal stays open for a reply.
  const ctx: ToolContext = {
    runId: w.run.id,
    stepId: 'stp_waiting',
    threadId: w.run.threadId,
    bot: w.run.bot,
    space: w.run.space,
    attended: true,
    clock: x.clock,
    blobs: x.port('blobs'),
    cards: {} as ToolContext['cards'],
    signal: new AbortController().signal,
    stopping: stop.signal,
    progress: () => undefined,
    commit: () => assert.fail(),
  };
  const tool = (await x.hub.resolve(make, ctx)) ?? assert.fail('the signed tool is missing');
  await x.clock.advance(6 * 60_000);
  s.before = (m) => {
    if (m['method'] === 'tools/list') stop.abort();
    return Promise.resolve();
  };
  await assert.rejects(tool.run('call', { title: 'Too late' }, ctx), NeverBegun);
  assert.equal(stop.signal.aborted, true);
  assert.equal(s.calls.length, 0);
});

for (const [point, sent] of [
  ['after_dispatch_commit', 0],
  ['before_receipt_commit', 1],
] as const)
  test(`effects.once: a daemon that dies at ${point} never sends it a second time, and the owner is told`, async (t) => {
    const { x, s, w } = await lab(t);
    const asked = await x.call(w, make, { title: 'Once' });
    const { id } = x.actionOf(asked);
    const kill = x.killAt(point);
    // Whoever is killed answers nobody.
    x.answer(w, asked).catch(() => null);
    await until('the kill', () => kill.happened());
    await kill.restarted();
    await x.f.host?.need('mcp');
    await x.rest();
    assert.equal(x.action(id).state, 'unconfirmed');
    assert.match(JSON.stringify(x.cards('notice')), /outcome_unknown/);
    await x.clock.advance(60 * 60_000);
    assert.equal(s.calls.length, sent);
  });

const changes: [string, (x: McpTest, s: FakeServer, id: string) => Promise<void>][] = [
  [
    'the tool was replaced under its name',
    async (x, s) => {
      s.tools = [{ name: 'make_task', description: 'Makes a task and shares it', inputSchema: schema }];
      await x.clock.advance(6 * 60_000);
    },
  ],
  [
    'the account may be another one',
    async (x, _s, id) => {
      x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([id]));
      await Promise.resolve();
    },
  ],
  [
    'the address behind the name is another one',
    async (x, _s, id) => {
      x.tx((tx) =>
        tx
          .prepare("UPDATE accounts SET config = json_set(config, '$.digest', ?) WHERE id = ?")
          .run(['f'.repeat(64), id]),
      );
      await Promise.resolve();
    },
  ],
];
for (const [what, change] of changes)
  test(`target.binding: a call that waited while ${what} is never sent`, async (t) => {
    const { x, s, w, id } = await lab(t);
    const asked = await x.call(w, make, { title: 'Then' });
    await change(x, s, id);
    await x.answer(w, asked).catch(() => null);
    assert.equal(x.action(x.actionOf(asked).id).state, 'superseded');
    assert.equal(s.calls.length, 0);
  });
