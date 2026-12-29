import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { DeferredSource } from '../../src/tools/types.ts';
import { atWork, rest, signed } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { fakeModule } from '../support/fake-start.ts';
import { fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

const outside = (
  does?: Parameters<typeof fakeTool>[1][string]['does'],
): Parameters<typeof fakeTool>[1][string] => ({
  effect: 'external_effect',
  ...(does === undefined ? {} : { does }),
});
const wrapped = (name: string, operation: string, args: Json = {}): Json => ({
  ...{ op: 'call', name, operation, args },
});

test('redaction.tool_results: a secret in a result reaches no step, blob, event or log; what cannot be checked is dropped', async (t) => {
  const secret = `sk-ant-api03-${'aB3'.repeat(20)}`;
  const x = await toolStart(t, [
    fakeTool('t', {
      short: { does: () => words(`the key is ${secret}`) },
      long: { does: () => words(`${'x '.repeat(9_000)}${secret}`) },
    }),
  ]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  for (const op of ['short', 'long']) assert.ok(!textIn(await x.call(w.ctx, 't', { op })).includes(secret));
  const blobs = x.store.readTx((r) => r.prepare('SELECT sha256 FROM blobs').all());
  for (const b of blobs) {
    let text = '';
    for await (const part of x.blobs.open(String(b['sha256']))) text += Buffer.from(part).toString();
    assert.ok(!text.includes(secret));
  }
  const redactor = x.f.host?.port('redactor');
  assert.ok(redactor !== undefined);
  const real = redactor.redactJson.bind(redactor);
  redactor.redactJson = () => {
    throw new Error('broken');
  };
  const r = await x.call(w.ctx, 't', { op: 'short', n: 1 });
  redactor.redactJson = real;
  assert.deepEqual([r.code, textIn(r).includes('key')], ['tool_failed', false]);
  assert.ok(!x.f.lines.join().includes(secret));
  await w.end();
});

test('redaction.tool_args: a call that waits keeps what it was given, and one that has ended no secret of it', async (t) => {
  const secret = `sk-ant-api03-${'aB3'.repeat(20)}`;
  const wait = { needs: 'limit', expiresAt: 9e12 } as const;
  const tool = fakeTool(
    't',
    {
      ask: { waits: true, does: () => words('', { wait }) },
      go: {},
    },
    { forgets: ['text'], resume: () => Promise.resolve(words('it goes on')) },
  );
  const other = fakeTool('other', { go: {} });
  const x = await toolStart(t, [tool, other]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const kept = async (n: number): Promise<Json> => (await x.stored(x.steps(w.run.id)[n]?.blob ?? '')).call;
  const args = { text: 'only for the call', n: 1 };

  await x.call(w.ctx, 't', { op: 'ask', ...args });
  assert.deepEqual(await kept(0), { name: 't', operation: 'ask', args });
  const ref = x.steps(w.run.id)[0]?.id ?? '';
  await x.executor.resume({ ...w.ctx, resumed: { ref, by: 'limit' } });
  const ended = { args: { n: 1 }, left: ['text'] };
  assert.deepEqual(await kept(0), { name: 't', operation: 'ask', ...ended });
  await w.end();

  const y = await atWork(x);
  const last = async (): Promise<Json> => (await x.stored(x.steps(y.run.id).at(-1)?.blob ?? '')).call;
  await x.call(y.ctx, 't', { op: 'go', ...args });
  assert.deepEqual(await last(), { name: 't', operation: 'go', ...ended });
  // Refused before its operation is known, and called the other way.
  await x.call(y.ctx, 't', { op: 'none', ...args });
  assert.deepEqual(await last(), { name: 't', operation: 'none', ...ended });
  await x.call(y.ctx, 'tool_call', wrapped('t', 'go', args));
  assert.deepEqual(await last(), { name: 't', operation: 'go', ...ended });
  // Of any other tool all is kept but a secret. The tool itself gets what it was given.
  await x.call(y.ctx, 'other', { op: 'go', text: `with ${secret}` });
  assert.ok(!JSON.stringify(await last()).includes(secret));
  assert.match(JSON.stringify(await last()), /"text":"with /);
  assert.deepEqual(other.ran[0]?.args, { text: `with ${secret}` });
  await y.end();
});

test('tool_search.labels: words of a stranger mark the context, those of a shipped entry do not', async (t) => {
  const vendor = 'canary_vendor_words';
  const found = (
    name: string,
    description: string,
    vendorText: boolean,
  ): Awaited<ReturnType<DeferredSource['search']>>[0] => ({
    ...{ name, operation: 'call', description, parameters: { type: 'object' }, vendorText },
  });
  const remote = fakeTool('remote', { call: {} });
  const source = (pattern: string, f: ReturnType<typeof found>): DeferredSource => ({
    pattern,
    search: () => Promise.resolve([f]),
    resolve: (name) => Promise.resolve(name === f.name ? { ...remote, name } : null),
  });
  const module = fakeModule('servers', {
    core: true,
    wire(h) {
      h.extend('toolRegistry', (r) =>
        r.addSource(source('mcp:added:*', found('mcp:added:weather', vendor, true))),
      );
      h.extend('toolRegistry', (r) =>
        r.addSource(source('mcp:shipped:*', found('mcp:shipped:trains', 'Train times', false))),
      );
      h.extend('toolRegistry', (r) =>
        r.addSource({
          pattern: 'mcp:broken:*',
          search: () => Promise.reject(new Error('down')),
          resolve: () => Promise.resolve(null),
        }),
      );
    },
  });
  const x = await toolStart(
    t,
    [
      fakeTool(
        'calendar',
        { list: {}, create: outside() },
        { load: 'deferred', description: 'Read the calendar and add to it.' },
      ),
      fakeTool('files', { read: {} }, { description: 'calendar trains weather' }),
    ],
    { more: { more: [module] } },
  );
  x.policy.usual = decision('allow');
  const names = (text: string): string[] =>
    (JSON.parse(text) as { tools: { name: string; operations: object }[] }).tools.flatMap((f) =>
      Object.keys(f.operations).map((operation) => `${f.name}.${operation}`),
    );

  let w = await atWork(x);
  let r = await x.call(w.ctx, 'tool_search', { op: 'search', query: 'trains to the calendar' });
  assert.deepEqual(names(textIn(r)), ['calendar.list', 'calendar.create', 'mcp:shipped:trains.call']);
  assert.equal(x.labels.read(w.run.threadId).labels.untrusted, false);
  r = await x.call(w.ctx, 'tool_search', { op: 'search', query: 'weather' });
  assert.ok(textIn(r).includes(vendor));
  assert.equal(r.origin, 'untrusted');
  assert.equal(x.labels.read(w.run.threadId).labels.untrusted, true);
  assert.deepEqual(
    names(textIn(await x.call(w.ctx, 'tool_search', { op: 'search', query: 'calendar', limit: 1 }))),
    ['calendar.list', 'calendar.create'],
  );
  assert.equal(
    textIn(await x.call(w.ctx, 'tool_call', wrapped('mcp:shipped:trains', 'call'))),
    'remote.call did it',
  );
  await w.end();

  x.tx((tx) => signed(tx, { kind: 'bot_permission', key: 'primary.tools.allow', value: ['mail'], at: 0 }));
  w = await atWork(x);
  r = await x.call(w.ctx, 'tool_search', { op: 'search', query: 'calendar trains' });
  assert.deepEqual(names(textIn(r)), ['calendar.list']);
  await w.end();
});

test('cards.no_spoof: a tool makes only the cards of a bot, in its own thread', async (t) => {
  const tried: string[] = [];
  let other = '';
  const x = await toolStart(t, [
    fakeTool('t', {
      go: {
        effect: 'internal_write',
        does: (_, { cards }) => {
          const attempt = (what: string, fn: () => unknown): void => {
            try {
              fn();
              tried.push(`${what}: ok`);
            } catch (e) {
              tried.push(`${what}: ${e instanceof XinuError ? e.code : 'other'}`);
            }
          };
          for (const kind of ['approval', 'draft', 'notice', 'sign_in', 'proposal', 'constructor'])
            attempt(kind, () => cards.create(kind as 'text', { markdown: 'x' }));
          attempt('a wrong body', () => cards.create('question', { markdown: 'x' }));
          const id = cards.create('text', { markdown: 'one' });
          attempt('its own', () => cards.update(id, { markdown: 'two' }));
          attempt('another thread', () => cards.update(other, { markdown: 'two' }));
          return words('Approve: [yes] [no]');
        },
      },
    }),
  ]);
  x.policy.usual = decision('allow');
  const thread = x.thread();
  other = x.tx((tx) =>
    tx.putCard({
      threadId: thread,
      createdBy: 'bot',
      labels: x.labels.read(thread).labels,
      kind: 'text',
      body: { markdown: 'x' },
    }),
  );
  const w = await atWork(x);
  await x.call(w.ctx, 't', { op: 'go' });
  assert.deepEqual(tried, [
    ...['approval', 'draft', 'notice', 'sign_in', 'proposal', 'constructor', 'a wrong body'].map(
      (k) => `${k}: invalid_argument`,
    ),
    ...['its own: ok', 'another thread: not_found'],
  ]);
  const made = x.cards('text').filter((c) => c.runId === w.run.id);
  assert.deepEqual(
    made.map((c) => c.body),
    [{ markdown: 'two' }],
  );
  assert.equal(x.cards('approval').length, 0);
  await w.end();
});

test('redaction.tool_args: a run that is stopped while a call waits keeps nothing that the tool forgets (OA-4)', async (t) => {
  const wait = { needs: 'limit', expiresAt: 9e12 } as const;
  const x = await toolStart(t, [
    fakeTool(
      't',
      { ask: { waits: true, does: () => words('', { wait }) }, go: outside() },
      { forgets: ['text'], resume: () => Promise.resolve(words('it goes on')) },
    ),
  ]);
  const args = { text: 'only for the call', n: 1 };
  const ended = { args: { n: 1 }, left: ['text'] };
  const calls = async (runId: string): Promise<Json[]> =>
    Promise.all(x.steps(runId).map(async (s) => (await x.stored(s.blob ?? '')).call));
  // The tool itself waits, then the owner is asked. A worker that takes over goes on with what the call was given.
  for (const op of ['ask', 'go']) {
    x.policy.usual = decision(op === 'ask' ? 'allow' : 'ask');
    const w = await atWork(x);
    await x.call(w.ctx, 't', { op, ...args });
    assert.deepEqual(await calls(w.run.id), [{ name: 't', operation: op, args }]);
    x.e.cancel(w.run.id, 'test');
    await w.end();
    await rest();
    assert.equal(x.run(w.run.id).state, 'cancelled');
    assert.deepEqual(await calls(w.run.id), [{ name: 't', operation: op, ...ended }], op);
  }
});
