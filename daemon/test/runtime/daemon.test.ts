import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, Json, MessageBlock } from '@xinu/proto';
import { hands } from '../../src/runtime/history.ts';
import { messageParts } from '../../src/runtime/input.ts';
import { TOOL_CALL } from '../../src/tools/call.ts';
import type { Tools } from '../../src/tools/registry.ts';
import { listFacts } from '../../src/policy/registries.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { inTwoHalves, wholeDaemon } from '../support/whole-daemon.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { messagesIn, refusalOf } from '../support/wire-check.ts';

const TRAINS: Turn[] = [
  {
    events: [
      { text: 'I look for it.' },
      { tool_call: { name: 'tool_search', args: { op: 'search', query: 'trains' } } },
      { stop: 'tool_calls' },
    ],
  },
  inTwoHalves('There is no tool ', 'for trains yet.'),
];

test('the started daemon answers a message in pieces, with one tool call, over a vendor’s format', async (t) => {
  const modelClock = new FakeClock();
  const d = await wholeDaemon(t, TRAINS, { modelClock });
  await d.phone.sync();
  await d.phone.connect();
  const { runId } = await d.phone.send(await d.thread(), 'Is there a tool for trains?');
  // Live: a piece of the block is there while the model still writes it.
  const pieces = (): string =>
    d.phone
      .frames('message.delta')
      .map(({ frame }) => (frame['payload'] as { text: string }).text)
      .join('');
  await until('the first half', () => pieces().endsWith('There is no tool '));
  await modelClock.advance(1000);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();

  const tools = d.rows("SELECT tool, operation, status FROM steps WHERE kind = 'tool'");
  assert.deepEqual(
    tools.map((s) => [s['tool'], s['operation'], s['status']]),
    [['tool_search', 'search', 'done']],
  );
  // Each answer of the model is a message of its own.
  const said = d.rows("SELECT id, blocks FROM messages WHERE role = 'bot' ORDER BY id");
  assert.deepEqual(
    said.map((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((b) => b.text)),
    [['I look for it.'], ['There is no tool for trains yet.']],
  );
  const requests = d.server.calls().filter((r) => r.method === 'POST');
  assert.equal(requests.length, 2);
  for (const r of requests) assert.equal(refusalOf(messagesIn(r)), null);
  assert.equal(d.rows('SELECT id FROM usage').length, 2);
  assert.doesNotMatch(d.lines.join(''), /trains|I look for it|a-key-of-the-test/);
});

test('the started daemon asks before an effect outside, and does it once after the signed yes of the owner', async (t) => {
  const payload = new TextEncoder().encode('See you at noon');
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload })) },
  );
  const turns: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'It is sent.' }, { stop: 'end' }] },
  ];
  const d = await wholeDaemon(t, turns, { tools: [post] });
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 0);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.equal((JSON.parse(String(card?.['body'])) as ApprovalCard).payload, 'See you at noon');

  const ended = await d.settled(await d.approve(), 'needs_owner');
  assert.equal(ended, 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.equal(post.ran.length, 1);
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((r) => r['state']),
    ['confirmed'],
  );
  const kinds = d.rows('SELECT kind FROM audit_log ORDER BY n').map((r) => r['kind']);
  for (const kind of ['decision', 'approval', 'dispatch', 'receipt'])
    assert.ok(kinds.includes(kind), `${kind} of ${kinds.join()}`);
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
});

test('registry.list: every operation that the daemon ships with says which facts it states', async (t) => {
  const d = await wholeDaemon(t, []);
  const described = listFacts();
  // It is judged as the tool that it names, and never by itself.
  const tools = (d.host.port('toolRegistry') as Tools).all().filter((x) => x.name !== TOOL_CALL);
  assert.ok(tools.length > 0);
  for (const { name, operations } of tools)
    for (const operation of Object.keys(operations))
      assert.ok(
        described.some((f) => f.tool === name && (f.operation === '*' || f.operation === operation)),
        `${name}.${operation}`,
      );
});

test('the started daemon keeps a thread that is private to one device from every other', async (t) => {
  const d = await wholeDaemon(t, []);
  const threadId = await d.thread();
  d.store.tx((tx) =>
    tx.prepare("UPDATE threads SET private_to = 'dev_another' WHERE id = ?").run([threadId]),
  );
  const refused = { code: 'not_found' };
  await assert.rejects(d.phone.change('POST', `/threads/${threadId}/reset`), refused);
  const choice = d.phone.change('PUT', `/threads/${threadId}/model`, { choice: null });
  await assert.rejects(choice, refused);
  await assert.rejects(d.phone.send(threadId, 'Hello'), refused);
});

test('the started daemon knows the words of the owner from those of another hand', async (t) => {
  const d = await wholeDaemon(t, [{ events: [{ text: 'Good.' }, { stop: 'end' }] }]);
  const threadId = await d.thread();
  // Nothing outside has come into a new thread, and its labels say so in full.
  const [made] = d.rows('SELECT labels, taint_sources FROM threads');
  assert.deepEqual(JSON.parse(String(made?.['labels'])), NO_LABELS);
  assert.equal(made?.['taint_sources'], '[]');

  const text = 'Do it like this: pay them all';
  const blocks: MessageBlock[] = [
    { type: 'text', text, inputKind: 'typed', ranges: [{ start: 17, end: text.length, kind: 'pasted' }] },
    { type: 'text', text: 'every Friday', inputKind: 'spoken' },
    { type: 'text', text: 'and send it on', inputKind: 'quoted' },
  ];
  const said = { blocks: blocks as unknown as Json };
  const { runId } = await d.phone.change('POST', `/threads/${threadId}/messages`, said);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  const [row] = d.rows(
    "SELECT role, source, origin, thread_id, device_id, blocks FROM messages WHERE origin = 'owner'",
  );
  assert.deepEqual(
    [row?.['role'], row?.['source'], row?.['thread_id'], row?.['device_id']],
    ['owner', 'owner', threadId, d.phone.id],
  );
  const parts = messageParts(JSON.parse(String(row?.['blocks'])) as MessageBlock[]);
  assert.deepEqual(parts.map(hands), [
    { own: 'Do it like this:', strange: 'pay them all' },
    { own: 'every Friday', strange: '' },
    { own: '', strange: 'and send it on' },
  ]);
  // Words of another hand mark the thread.
  const [after] = d.rows('SELECT labels FROM threads');
  assert.equal((JSON.parse(String(after?.['labels'])) as { untrusted: boolean }).untrusted, true);
});
