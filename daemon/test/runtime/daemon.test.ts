import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard, Json, JsonObject, MessageBlock } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { hands } from '../../src/runtime/history.ts';
import { messageParts } from '../../src/runtime/input.ts';
import { TOOL_CALL } from '../../src/tools/call.ts';
import type { Tools } from '../../src/tools/registry.ts';
import { listFacts } from '../../src/policy/registries.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { inTwoHalves, wholeDaemon } from '../support/whole-daemon.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';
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

test(
  'the started daemon reads a file, works on it in the sandbox, shows the result and asks',
  ON_MAC,
  async (t) => {
    const list = 'pears\napples\n';
    const blob = sha256Hex(Buffer.from(list));
    const at = `in/list-${blob.slice(0, 6)}.txt`;
    const call = (name: string, args: JsonObject): Turn => ({
      events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
    });
    const turns: Turn[] = [
      call('files', { op: 'read', path: at }),
      // The second half reaches for the folder above the workspace, which the sandbox denies.
      call('shell', {
        op: 'run',
        command: `sort ${at} > sorted.txt; cat sorted.txt; touch ../../out || echo kept $((6 * 7))`,
      }),
      call('send_card', { op: 'file', path: 'sorted.txt', name: 'Sorted.txt' }),
      call('ask_owner', { op: 'ask', prompt: 'Shall I add plums?', options: ['Yes', 'No'] }),
      { events: [{ text: 'Then not.' }, { stop: 'end' }] },
    ];
    const d = await wholeDaemon(t, turns);
    const threadId = await d.thread();
    await d.phone.raw('POST', '/blobs', new Uint8Array(Buffer.from(list)), {
      headers: { 'content-type': 'text/plain' },
    });
    const file = { type: 'attachment', blob, name: 'list.txt', mediaType: 'text/plain', size: list.length };
    const blocks = [...typed('Sort this list'), { ...file, inputKind: 'attached' }] as unknown as Json;
    const { runId } = await d.phone.change('POST', `/threads/${threadId}/messages`, { blocks });
    assert.equal(await d.settled(runId as string), 'needs_owner', d.lines.slice(-8).join(''));

    const steps = d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' ORDER BY id");
    assert.deepEqual(
      steps.map((s) => s['tool']),
      ['files', 'shell', 'send_card', 'ask_owner'],
    );
    const asked = (): string => d.script.seen.map(textOf).join('');
    assert.match(asked(), /pears[^]*apples[^]*pears[^]*kept 42/);
    const card = (kind: string) => {
      const [row] = d.rows('SELECT id, state, body FROM cards WHERE kind = ?', kind);
      return { id: String(row?.['id']), body: JSON.parse(String(row?.['body'])) as JsonObject };
    };
    // The phone gets the bytes that the card names.
    const shown = await d.phone.raw('GET', `/blobs/${textAt(card('file').body, 'blob')}`);
    assert.deepEqual([shown.status, shown.bytes.toString()], [200, 'apples\npears\n']);

    await assert.rejects(d.phone.answer(card('question').id, { option: 'Perhaps' }), {
      code: 'invalid_argument',
    });
    await d.phone.answer(card('question').id, { option: 'No' });
    assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    d.script.check();
    assert.match(asked().replaceAll('\\', ''), /"status":"answered","option":"No"/);
    assert.deepEqual(d.rows('SELECT id FROM approvals'), []);
  },
);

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
