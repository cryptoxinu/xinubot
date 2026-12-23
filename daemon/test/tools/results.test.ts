import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { DeferredSource } from '../../src/tools/types.ts';
import { atWork } from '../support/engine-start.ts';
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
    (JSON.parse(text) as { tools: { name: string; operation: string }[] }).tools.map(
      (f) => `${f.name}.${f.operation}`,
    );

  let w = await atWork(x);
  let r = await x.call(w.ctx, 'tool_search', { op: 'search', query: 'trains to the calendar' });
  assert.deepEqual(names(textIn(r)), ['calendar.create', 'calendar.list', 'mcp:shipped:trains.call']);
  assert.equal(x.labels.read(w.run.threadId).labels.untrusted, false);
  r = await x.call(w.ctx, 'tool_search', { op: 'search', query: 'weather' });
  assert.ok(textIn(r).includes(vendor));
  assert.equal(r.origin, 'untrusted');
  assert.equal(x.labels.read(w.run.threadId).labels.untrusted, true);
  assert.deepEqual(
    names(textIn(await x.call(w.ctx, 'tool_search', { op: 'search', query: 'calendar', limit: 1 }))),
    ['calendar.create'],
  );
  assert.equal(
    textIn(await x.call(w.ctx, 'tool_call', wrapped('mcp:shipped:trains', 'call'))),
    'remote.call did it',
  );
  await w.end();

  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO policy_items (id, kind, key, value, state, created_at) VALUES ('p', 'bot_permission', 'primary.tools.allow', '["mail"]', 'in_force', 0)`,
      )
      .run([]),
  );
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
