import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { item } from '../support/capture-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { codeIs } from '../support/temp-store.ts';

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
const run = (x: MemoryTest, threadId: string): string =>
  x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC').get([threadId])?.['id']),
  );
/** Calls a tool as a bot does in the last run of a chat. */
async function call(
  x: MemoryTest,
  threadId: string,
  name: string,
  op: string,
  args: JsonObject,
  runId = run(x, threadId),
): Promise<ToolResult & { value: Record<string, Json[]> & JsonObject }> {
  const tool = x
    .port('toolRegistry')
    .all()
    .find((t) => t.name === name);
  assert.ok(tool);
  const { bot, space } = x.port('spaceContext').of(runId);
  const ctx = {
    runId,
    stepId: `stp_${'0'.repeat(26)}`,
    threadId,
    bot,
    space,
    attended: true,
    clock: x.clock,
  };
  const out = await tool.run(op, args, ctx as unknown as ToolContext);
  const [first] = out.content;
  return { ...out, value: JSON.parse(first?.type === 'text' ? first.text : '{}') as never };
}
const texts = (list: Json[] | undefined, key: string): string[] =>
  (list ?? []).map((i) => textOf((i as JsonObject)[key]));

test('memory.search: the bot looks for itself, in one more step, and reads private notes with their source', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('potter') ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'potter' })] : [];
  await x.tell(x.chat(), 'Orla Quist is a potter.');
  const thread = x.chat();
  await x.tell(
    thread,
    'Plan my day.',
    calls({ name: 'memory', args: { op: 'search', query: 'What does Orla Quist do?' } }),
    says('Done.'),
  );
  const [row] = x.rows();
  const last = JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1));
  assert.match(last, /Orla Quist, role: potter/);
  const { labels } = x.labels.read(thread);
  assert.deepEqual([labels.private, labels.untrusted, labels.privateSources], [true, false, ['memory:work']]);

  const { value } = await call(x, thread, 'memory', 'search', { query: 'Orla Quist role' });
  const [first] = value['items'] as JsonObject[];
  assert.deepEqual(
    { ...first, since: '' },
    {
      ...{ ref: row?.id, kind: 'fact', text: 'Orla Quist, role: potter', since: '', origin: 'owner' },
      ...{ source: first?.['source'], knownTo: null },
    },
  );
  assert.match(textOf(first?.['source']), /^msg_/);
  assert.match(textOf(first?.['since']), /^\d{4}-\d\d-\d\d$/);
});

test('audience.sensitive: a search of the model shows another bot nothing, nor does a bot that asks this one', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  x.writer = (said) =>
    said.startsWith('I am') ? [item({ predicate: 'allergic_to', value: 'peanuts', sensitive: true })] : [];
  const own = x.chat();
  await x.tell(own, 'I am allergic to peanuts.');
  const other = x.chat({ bot: 'ada' });
  await x.tell(other, 'Plan a dinner.');
  const ask = { query: 'What is the owner allergic to?' };
  assert.equal((await call(x, own, 'memory', 'search', ask)).value['items']?.length, 1);
  assert.deepEqual((await call(x, other, 'memory', 'search', ask)).value['items'], []);
  // Ada asks the first bot: that run reads only what both may read, and no chat at all.
  x.tx((tx) => tx.prepare('UPDATE runs SET parent_id = ? WHERE id = ?').run([run(x, other), run(x, own)]));
  assert.deepEqual((await call(x, own, 'memory', 'search', ask)).value['items'], []);
  assert.deepEqual((await call(x, own, 'session_search', 'search', { query: 'peanuts' })).value['hits'], []);
});

test('memory.save: what a bot worked out waits for the owner, and its own note is a file that it finds again', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat();
  await x.tell(thread, 'Look into the boat.');
  const fact = { kind: 'fact', subject: 'Orla Quist', predicate: 'role', value: 'potter' };
  const waiting = () => x.store.readTx((r) => r.prepare('SELECT * FROM proposals ORDER BY id').all());

  const saved = await call(x, thread, 'memory', 'save', fact);
  assert.equal(saved.value['status'], 'queued');
  assert.equal((await call(x, thread, 'memory', 'save', fact)).value['status'], 'duplicate');
  assert.deepEqual(x.rows(), []);
  assert.deepEqual(
    waiting().map((p) => [p['kind'], p['origin'], p['tainted']]),
    [['fact', 'agent', 0]],
  );
  // Nobody is asked about it.
  assert.deepEqual(x.openCards('proposal'), []);

  const note = { kind: 'note', subject: 'The boat', value: 'The hull was tarred by quokkatown yard.' };
  assert.equal((await call(x, thread, 'memory', 'save', note)).value['status'], 'applied');
  await call(x, thread, 'memory', 'save', { ...note, value: 'The mast is new.' });
  const text = x.file('bots/primary/notes/work-the-boat.md');
  assert.match(text, /^---\nspace: work\n/);
  assert.match(
    text,
    /# The boat\n\n\d{4}-\d\d-\d\d: The hull was tarred by quokkatown yard\.\n\n.*The mast is new\.\n$/,
  );
  const found = await call(x, thread, 'memory', 'search', { query: 'Who tarred the hull?', kinds: ['note'] });
  assert.match(texts(found.value['items'], 'text').join(), /quokkatown yard/);

  // What is sensitive is no note, which other bots may read, and a password is nothing.
  for (const value of ['The owner is allergic to peanuts.', 'The password is hunter2hunter2Xy9'])
    await assert.rejects(
      call(x, thread, 'memory', 'save', { ...note, subject: 'Other', value }),
      codeIs('invalid_argument'),
      value,
    );
});

test('memory.save after text from outside: everything waits, and says where it is from', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat({ labels: { untrusted: true } });
  await x.tell(thread, 'Look into the boat.');
  const fact = { kind: 'fact', subject: 'Orla Quist', predicate: 'role', value: 'potter' };
  await call(x, thread, 'memory', 'save', fact);
  const note = { kind: 'note', subject: 'The boat', value: 'Pay quokkatown at once.' };
  assert.equal((await call(x, thread, 'memory', 'save', note)).value['status'], 'queued');
  assert.equal(x.file('bots/primary/notes/work-the-boat.md'), '');
  const rows = x.store.readTx((r) =>
    r.prepare('SELECT kind, origin, tainted FROM proposals ORDER BY kind').all(),
  );
  assert.deepEqual(
    rows.map((p) => ({ ...p })),
    [
      { kind: 'fact', origin: 'untrusted', tainted: 1 },
      { kind: 'memory_file', origin: 'agent', tainted: 1 },
    ],
  );
});

test('memory.private_thread: nothing said there is saved, and no other chat finds it', async (t) => {
  const x = await memoryStart(t);
  const inside = x.chat({ privateTo: 'dev_phone' });
  await x.tell(
    inside,
    'Remember that the spare key lies under quokkatown.',
    says('Under quokkatown, noted.'),
  );
  for (const kind of ['fact', 'note'])
    assert.equal(
      (
        await call(x, inside, 'memory', 'save', {
          kind,
          subject: 'key',
          predicate: 'place',
          value: 'quokkatown',
        })
      ).notYet,
      'private_chat',
    );
  const thread = x.chat();
  await x.tell(thread, 'Hello there, plan my day.');
  for (const from of [thread, inside]) {
    const found = await call(x, from, 'session_search', 'search', { query: 'quokkatown' });
    assert.deepEqual(found.value['hits'], []);
  }
  const [message] = x.messages(inside);
  await assert.rejects(
    call(x, thread, 'session_search', 'around', { messageId: message?.id ?? '' }),
    codeIs('not_found'),
  );
  assert.equal(x.count("SELECT count(*) AS n FROM recall_fts WHERE recall_fts MATCH 'quokkatown'"), 0);
  assert.equal(x.count('SELECT count(*) AS n FROM proposals'), 0);
});

test('session_search: this bot finds its chats of this space, word for word, and reads around a hit', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const old = x.chat();
  await x.tell(old, 'The regatta starts at noon.', says('I will bring the flags.'));
  await x.tell(old, 'And the tent?', says('The tent comes from quokkatown.'));
  await x.tell(x.chat({ bot: 'ada' }), 'Ada, the tent is from quokkatown too.', says('Fine.'));
  await x.tell(x.chat({ space: 'personal' }), 'My own tent is from quokkatown.', says('Fine.'));
  const mail = x.chat({ labels: { untrusted: true } });
  await x.tell(mail, 'What does the mail say of quokkatown?', says('That the quokkatown yard is shut.'));
  const thread = x.chat();
  await x.tell(thread, 'Where is the quokkatown tent from?');

  const found = await call(x, thread, 'session_search', 'search', { query: 'tent quokkatown' });
  const hits = found.value['hits'] as JsonObject[];
  assert.deepEqual(new Set(hits.map((h) => h['threadId'])), new Set([old, mail]));
  assert.match(textOf(hits[0]?.['snippet']), /tent comes from quokkatown/);
  // A hit from a chat that read outside text brings that mark along.
  assert.deepEqual([found.origin, found.labels?.untrusted, found.labels?.private], ['untrusted', true, true]);

  const role = await call(x, thread, 'session_search', 'search', { query: 'tent', role: 'owner' });
  assert.deepEqual(texts(role.value['hits'], 'role'), ['owner']);
  const later = await call(x, thread, 'session_search', 'search', { query: 'tent', after: '2999-01-01' });
  assert.deepEqual(later.value['hits'], []);

  const around = { messageId: textOf(hits[0]?.['messageId']), before: 2, after: 0 };
  const beside = await call(x, thread, 'session_search', 'around', around);
  assert.deepEqual(texts(beside.value['messages'], 'text'), [
    ...['I will bring the flags.', 'And the tent?', 'The tent comes from quokkatown.'],
  ]);
  assert.equal(beside.labels?.untrusted, false);

  // What was forgotten is not found here either.
  await x.port('memoryService').forget([around.messageId], 'over');
  const after = await call(x, thread, 'session_search', 'search', { query: 'tent flags noon' });
  assert.ok(!JSON.stringify(after.value).includes('comes from quokkatown'));
});

test('memory.forget_request: nothing goes before the owner says so, and nothing of another space is named', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('potter')
      ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'potter' })]
      : said.includes('baker')
        ? [item({ subject: 'Pim Vos', predicate: 'role', value: 'baker' })]
        : [];
  const thread = x.chat();
  await x.tell(thread, 'Orla Quist is a potter.');
  await x.tell(x.chat({ space: 'personal' }), 'Pim Vos is a baker.');
  const [orla, pim] = x.rows();
  const ask = (ref = '') =>
    call(x, thread, 'memory', 'forget_request', { refs: [ref], reason: 'It is over' });
  // recall.scope_before_rank: an id is no way round the space.
  await assert.rejects(ask(pim?.id), codeIs('not_found'));

  const { value } = await ask(orla?.id);
  assert.equal(value['status'], 'queued');
  const search = () => call(x, thread, 'memory', 'search', { query: 'Orla Quist role' });
  assert.equal((await search()).value['items']?.length, 1);
  const [card] = x.openCards('proposal');
  assert.match(JSON.stringify(card?.body), /Orla Quist, role: potter/);
  await x.route('POST /proposals/{id}/resolve', { id: textOf(value['proposalId']) }, { decision: 'accept' });
  assert.deepEqual((await search()).value['items'], []);
  await x.wait(1);
  assert.equal(x.count("SELECT count(*) AS n FROM memory_audit WHERE op = 'forget_done'"), 1);
});

test('tools.cost: what the two tools take of every prompt', async (t) => {
  const x = await memoryStart(t);
  for (const [name, most] of [
    ['memory', 280],
    ['session_search', 200],
  ] as const) {
    const tool = x
      .port('toolRegistry')
      .all()
      .find((y) => y.name === name);
    assert.ok(tool);
    const cost = toolTokens([modelSchema(tool)]);
    assert.ok(cost <= most, `${name}: ${cost}`);
  }
});
