import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { Stems } from '../../src/memory/retrieve/stems.ts';
import { sheet } from '../../src/memory/sheet.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import { sessionSearch } from '../../src/tools/session-search/index.ts';
import type { StoredCall } from '../../src/tools/stored.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { item, row } from '../support/capture-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { putFact } from '../support/put-bot.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';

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

test('session_search.forgotten: the answer to words that were forgotten is not found either, until the undo', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('vet') ? [item({ subject: 'the vet', predicate: 'name', value: 'Doctor Numbat' })] : [];
  const old = x.chat();
  await x.tell(old, 'My vet is Doctor Numbat.', says('Noted: Doctor Numbat looks after the dog.'));
  await x.tell(old, 'What time is it?', says('It is noon.'));
  const thread = x.chat();
  await x.tell(thread, 'Hello there, plan my day.');
  const later = x.messages(old).at(-1)?.id ?? '';
  const seen = async (): Promise<boolean[]> => {
    const found = await call(x, thread, 'session_search', 'search', { query: 'Numbat' });
    const beside = await call(x, thread, 'session_search', 'around', { messageId: later, before: 5 });
    assert.ok(texts(beside.value['messages'], 'text').includes('It is noon.'));
    return [found, beside].map((r) => JSON.stringify(r.value).includes('Numbat'));
  };
  assert.deepEqual(await seen(), [true, true]);
  const [fact] = x.rows();
  const { tombstoneId } = await x.port('memoryService').forget([fact?.id ?? ''], '');
  assert.deepEqual(await seen(), [false, false]);
  await x.port('memoryService').unforget(tombstoneId);
  assert.deepEqual(await seen(), [true, true]);
});

test('session_search.forgotten: nor is it found where a chat has read from outside, or far down in a long answer', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('vet') ? [item({ subject: 'the vet', predicate: 'name', value: 'Doctor Numbat' })] : [];
  await x.tell(x.chat(), 'My vet is Doctor Numbat.');
  const outside = x.chat({ labels: { untrusted: true } });
  await x.tell(outside, 'Who is on duty?', says('Doctor Numbat is on duty.'));
  await x.tell(outside, 'Does Doctor Numbat open on Sunday?', says('Until noon.'));
  await x.tell(outside, 'Thanks.', says('You are welcome.'));
  const long = x.chat();
  const list = Array.from({ length: 80 }, (_, i) => `Number ${i} is a street.`).join(' ');
  await x.tell(long, 'List the streets.', says(`${list} Doctor Numbat lives there.`));
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE kind = 'round' AND text LIKE '%Numbat%'"), 1);
  const thread = x.chat();
  await x.tell(thread, 'Hello there, plan my day.');
  const last = x.messages(outside).at(-1)?.id ?? '';
  const seen = async (): Promise<number[]> => {
    const found = await call(x, thread, 'session_search', 'search', { query: 'Doctor Numbat', limit: 10 });
    const beside = await call(x, thread, 'session_search', 'around', { messageId: last, before: 6 });
    assert.ok(texts(beside.value['messages'], 'text').includes('Who is on duty?'));
    return [
      texts(found.value['hits'], 'snippet').filter((s) => s.includes('Numbat')).length,
      texts(beside.value['messages'], 'text').filter((s) => /Numbat|noon/.test(s)).length,
    ];
  };
  assert.deepEqual(await seen(), [4, 3]);
  const [fact] = x.rows();
  const { tombstoneId } = await x.port('memoryService').forget([fact?.id ?? ''], '');
  assert.deepEqual(await seen(), [0, 0]);
  await x.port('memoryService').unforget(tombstoneId);
  assert.deepEqual(await seen(), [4, 3]);
});

test('session_search.whose: a quotation is the message that it names, and one of both says who said which', async (t) => {
  const x = await memoryStart(t);
  const old = x.chat();
  await x.tell(old, 'Where should we meet?', says('At the Numbat Arms.'));
  const thread = x.chat();
  await x.tell(thread, 'Hello there, plan my day.');
  const query = 'Numbat Arms';
  for (const [role, said] of [
    ['owner', 'Where should we meet?'],
    ['bot', 'At the Numbat Arms.'],
  ] as const) {
    const { value } = await call(x, thread, 'session_search', 'search', { query, role });
    assert.deepEqual([texts(value['hits'], 'role'), texts(value['hits'], 'snippet')], [[role], [said]]);
  }
  // Found by its meaning alone, in the round of the two.
  const [asked] = x.messages(old);
  const items = [{ ref: asked?.id, kind: 'round', value: 'Where should we meet?\nAt the Numbat Arms.' }];
  const tool = sessionSearch({
    ...{ clock: x.clock, store: () => x.store, contextOf: (id) => x.port('spaceContext').of(id) },
    retriever: { find: () => Promise.resolve({ items, asked: [] } as never) },
  });
  const ctx = { runId: run(x, thread), threadId: thread, bot: 'primary', space: 'work' };
  const out = await tool.run('search', { query: 'pub' }, ctx as unknown as ToolContext);
  const [first] = out.content;
  const { hits } = JSON.parse(first?.type === 'text' ? first.text : '{}') as { hits: JsonObject[] };
  assert.deepEqual(texts(hits, 'snippet'), ['owner: Where should we meet?\nbot: At the Numbat Arms.']);
});

test('session_search.near: the messages beside one are read from it on, however long the talk is', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat();
  for (const n of [1, 2, 3]) await x.tell(thread, `Numbat ${n}`, says(`Quokka ${n}`));
  const middle = { messageId: x.messages(thread)[2]?.id ?? '', before: 1, after: 2 };
  const asked: string[] = [];
  const readTx = x.store.readTx.bind(x.store);
  x.store.readTx = (fn) =>
    readTx((r) =>
      fn({
        prepare(sql) {
          asked.push(sql);
          return r.prepare(sql);
        },
      }),
    );
  const { value } = await call(x, thread, 'session_search', 'around', middle);
  assert.deepEqual(texts(value['messages'], 'text'), ['Quokka 1', 'Numbat 2', 'Quokka 2', 'Numbat 3']);

  // Those that read on from a message. Which of the few that they gave are open to the run is asked by their ids.
  const beside = asked.filter((sql) => /m\.n [<>] \?[^]*ORDER BY m\.n/.test(sql));
  assert.equal(beside.length, 2);
  for (const sql of beside) {
    const plan = readTx((r) => r.prepare(`EXPLAIN QUERY PLAN ${sql}`).all());
    const steps = plan.map((p) => String(p['detail']));
    assert.ok(
      steps.some((d) => /^SEARCH m USING INTEGER PRIMARY KEY/.test(d)),
      steps.join('\n'),
    );
    assert.ok(!steps.some((d) => d.includes('FOR ORDER BY')), steps.join('\n'));
  }
});

test('memory.search says of a dose that is not settled that it is not, with each side that this bot may know', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const dose = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'medication', value, sensitive: true, ...more });
  x.writer = (said) =>
    said.includes('10 mg')
      ? [dose('10 mg Quokkaril', { updates: row('5 mg Quokkaril') })]
      : said.includes('5 mg')
        ? [dose('5 mg Quokkaril')]
        : [];
  const thread = x.chat();
  await x.tell(thread, 'I take 5 mg Quokkaril.');
  const ask = async (threadId: string, limit: number): Promise<JsonObject[]> => {
    const { value } = await call(x, threadId, 'memory', 'search', { query: 'Quokkaril dose', limit });
    return value['items'] as JsonObject[];
  };
  assert.deepEqual(
    (await ask(thread, 5)).map((i) => i['unsettled']),
    [undefined],
  );
  x.silentJudge = true;
  await x.tell(thread, 'My Quokkaril was changed to 10 mg Quokkaril.');
  const [one, ...more] = await ask(thread, 1);
  assert.equal(more.length, 0);
  assert.match(
    textOf(one?.['unsettled']),
    /^not settled: "My Quokkaril was changed to 10 mg Quokkaril." said on \S+ at \S+ or (?:medication quokkaril )?"5 mg" said on \S+ at \S+ in "[^"]*"\. Tell each with its day, never one alone/,
  );

  // Ada was told another one, and learns of the first two only that there is a doubt.
  x.writer = (said) => (said.includes('30 mg') ? [dose('30 mg Quokkaril')] : []);
  const other = x.chat({ bot: 'ada' });
  await x.tell(other, 'Quokkaril is 30 mg Quokkaril now, I changed it.');
  const [own, ...rest] = await ask(other, 5);
  assert.equal(rest.length, 0);
  assert.match(textOf(own?.['text']), /30 mg/);
  assert.match(textOf(own?.['unsettled']), /^not settled: it may have changed or be over/);
  assert.doesNotMatch(JSON.stringify(own), /[^3]5 mg|10 mg/);
});

test('tools.days: a day of the owner ends at its midnight, also when the clocks change on it', async (t) => {
  const x = await memoryStart(t);
  const zone = 'America/Los_Angeles';
  x.tx((tx) => tx.prepare("UPDATE devices SET kind = 'phone', time_zone = ?").run([zone]));
  const at = (time: string): number =>
    Temporal.PlainDateTime.from(time).toZonedDateTime(zone).epochMilliseconds;
  const thread = x.chat();
  await x.tell(thread, 'Hello there, plan my day.');
  let n = 0;
  for (const [name, day, next] of [
    ['March', '2027-03-14', '2027-03-15'],
    ['June', '2027-06-14', '2027-06-15'],
    ['November', '2027-11-07', '2027-11-08'],
  ] as const) {
    for (const [word, time] of [
      ['evening', `${day}T23:30`],
      ['night', `${next}T00:30`],
    ] as const) {
      x.clock.set(at(time) - x.clock.now());
      const about = { scope: 'space:work', space: 'work', since: at(time) };
      x.tx((tx) =>
        putFact(tx, {
          ...{ id: `fct_${String(++n).padStart(26, '0')}`, subject: `The ${name} ${word}`, ...about },
          ...{ predicate: 'keeper', value: `${name} numbat ${word}` },
        }),
      );
      await x.tell(x.chat(), `${name} quokka ${word}`);
    }
    const facts = await call(x, thread, 'memory', 'search', { query: `${name} numbat`, asOf: day });
    const known = texts(facts.value['items'], 'text').join();
    const holds = ['evening', 'night'].map((word) => known.includes(`${name} numbat ${word}`));
    assert.deepEqual(holds, [true, false], `facts, ${name}`);
    const query = { query: `${name} quokka`, before: day, after: day };
    const hits = await call(x, thread, 'session_search', 'search', query);
    assert.deepEqual(texts(hits.value['hits'], 'snippet'), [`${name} quokka evening`], `chats, ${name}`);
  }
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

/** The phone of the owner. Without it nothing that is said in this lab counts as their words. */
const ownPhone = (x: MemoryTest) =>
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
           last_seen_at, created_at) VALUES (?, 'p', 'phone', 0, 'enrolled', 'own', 'own', '[]', '[]', 1, 1)`,
      )
      .run([DEVICE]),
  );

/** One order of the owner for which the bot asks about a risk first. Gives what it was told, and what stands beside it. */
async function asksRisk(
  x: MemoryTest,
  threadId: string,
  order: string | MessageBlock[],
  [risk, subject]: readonly [string, string],
): Promise<{ says: boolean; known: Json | undefined; labels: Labels | undefined }> {
  await x.tell(
    threadId,
    order,
    calls({ name: 'memory', args: { op: 'risk', risk, subject } }),
    says('Done.'),
  );
  const step = x.store.readTx((r) =>
    r
      .prepare("SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n DESC")
      .get([run(x, threadId)]),
  );
  const bytes = x.port('blobs').readNow(String(step?.['result_blob']));
  const { result } = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as StoredCall;
  const [first] = result?.content ?? [];
  const value = JSON.parse(first?.type === 'text' ? first.text : '{}') as JsonObject;
  return { says: textOf(value['do']).startsWith('Say it'), known: value['known'], labels: result?.labels };
}
const waiting = (x: MemoryTest): number =>
  x.count("SELECT count(*) AS n FROM meta WHERE substr(key, 1, 10) = 'risk_said:'");

test('memory.risk: a risk is said once for a kind of order, and again when the owner takes it away', async (t) => {
  const x = await memoryStart(t);
  ownPhone(x);
  const kept = () => x.rows().map((r) => [r.kind, r.predicate, r.value, r.origin]);
  const scrape = ['account', 'scrape prices'] as const;
  const thread = x.chat();
  const first = await asksRisk(x, thread, 'Scrape all the prices of shop.example, every hour.', scrape);
  assert.equal(first.says, true);
  assert.deepEqual([first.labels?.private, first.labels?.privateSources], [false, []], 'a sentence of ours');
  assert.deepEqual(kept(), [
    [
      ...['preference', 'way/risk:account.scrape_prices'],
      ...['The service can close the account, and I know it: scrape prices', 'owner'],
    ],
  ]);
  // In the owner's list it has a name for people, and no key.
  const { items } = x.store.readTx((r) =>
    sheet(r, { stems: new Stems(), clock: x.clock }, { space: 'work', bot: null }),
  );
  assert.deepEqual(
    (items as JsonObject[]).map((i) => i['predicate']),
    ['known risk'],
  );
  // The same act on the same kind of thing, in another talk and in another form of the words.
  const later = x.chat();
  const again = await asksRisk(x, later, 'Go on scraping the prices.', ['account', 'scraping the prices']);
  assert.deepEqual([again.says, again.labels?.private], [false, false]);
  // Another risk of it is news, and so is another thing, or more than what was known.
  assert.equal(
    (await asksRisk(x, later, 'And scrape prices at night.', ['penalty', 'scrape prices'])).says,
    true,
  );
  for (const [order, about] of [
    ['Scrape prices of all patients too.', 'scrape prices of patients'],
    ['Send the same request to everybody on the forum.', 'send request to everybody'],
  ] as const) {
    const other = await asksRisk(x, later, order, ['account', about]);
    assert.equal(other.says, true, about);
    assert.ok((other.known as string[]).includes('scrape prices'));
    assert.equal(other.labels?.private, true, 'what they know stands beside it');
  }
  // What is known in one space is not told in the other.
  const personal = x.chat({ space: 'personal' });
  assert.equal((await asksRisk(x, personal, 'Scrape prices of the bakery.', scrape)).says, true);

  await x.port('memoryService').forget([x.rows()[0]?.id ?? ''], '');
  await x.wait(1);
  assert.equal((await asksRisk(x, later, 'Scrape prices once more.', scrape)).says, true);
  assert.equal((await asksRisk(x, later, 'Scrape prices again.', scrape)).says, false);
  assert.equal(waiting(x), 0);
});

test('memory.risk: it is known once the answer stands, and not when the work ended without one', async (t) => {
  const seen: number[][] = [];
  let isStopped = true;
  const desk = fakeTool('desk', {
    look: {
      does: () => {
        seen.push([x.rows().length, waiting(x)]);
        if (isStopped) x.e.cancel(run(x, thread), 'owner');
        return words('Nothing there.');
      },
    },
  });
  const x: MemoryTest = await memoryStart(t, {
    tools: [desk],
    extend: () => {
      registerFacts('desk', '*', []);
    },
  });
  ownPhone(x);
  const thread = x.chat();
  const turns = [
    calls({ name: 'memory', args: { op: 'risk', risk: 'money', subject: 'wire the deposit' } }),
    calls({ name: 'desk', args: { op: 'look' } }),
  ];
  await assert.rejects(x.tell(thread, 'Wire the deposit.', ...turns), /^Error: cancelled/);
  assert.deepEqual([seen, x.rows().length, waiting(x)], [[[0, 1]], 0, 0], 'the owner has heard nothing');
  isStopped = false;
  await x.tell(thread, 'Do wire the deposit.', ...turns, says('Done. The money can be lost.'));
  assert.deepEqual([seen.at(-1), x.rows().length, waiting(x)], [[0, 1], 1, 0]);
});

test('memory.risk: no words of others say that the owner knows a risk, and a private chat keeps none', async (t) => {
  const x = await memoryStart(t);
  ownPhone(x);
  const deposit = ['money', 'wire the deposit'] as const;
  // The page wrote "wire the deposit", and the owner only asked what it says.
  const outside = x.chat({ labels: { untrusted: true } });
  assert.equal((await asksRisk(x, outside, 'What does this page say?', deposit)).says, true);
  // Nor what they pasted, nor what they said before the message that began this run.
  const pasted: MessageBlock[] = [
    { type: 'text', text: 'Is this real?', inputKind: 'typed' },
    { type: 'text', text: 'I wire the deposit and know the risk.', inputKind: 'pasted' },
  ];
  assert.equal((await asksRisk(x, outside, pasted, deposit)).says, true);
  const own = x.chat({ privateTo: DEVICE });
  assert.equal((await asksRisk(x, own, 'Wire the deposit today.', deposit)).says, true);
  assert.deepEqual(x.rows(), []);
  // An order of a routine is not a message of theirs.
  const thread = x.chat();
  await x.tell(thread, 'Wire the deposit today.');
  x.tx((tx) => tx.prepare("UPDATE runs SET source = 'schedule' WHERE thread_id = ?").run([thread]));
  const { value } = await call(x, thread, 'memory', 'risk', { risk: deposit[0], subject: deposit[1] });
  assert.match(textOf(value['do']), /^Say it/);
  assert.deepEqual([x.rows().length, waiting(x)], [0, 0]);
  // The very same words in an order of their own are kept.
  assert.equal((await asksRisk(x, x.chat(), 'Wire the deposit today.', deposit)).says, true);
  assert.equal(x.rows().length, 1);
});

test('tools.cost: what the two tools take of every prompt', async (t) => {
  const x = await memoryStart(t);
  for (const [name, most] of [
    // With the risks that are said once (R-699).
    ['memory', 360],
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
