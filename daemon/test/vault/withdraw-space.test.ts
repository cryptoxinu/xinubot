import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tasksWhere, writeTask } from '../../src/bots/delegation/tasks.ts';
import { systemClock } from '../../src/clock.ts';
import { noteUpload } from '../../src/gateway/files.ts';
import { idMaker } from '../../src/ids.ts';
import { askedBy, markTaught, taughtOf } from '../../src/tasks/teach/taught.ts';
import { importStart } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';
import { finds } from '../support/spellings.ts';
import { until } from '../support/model-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { calls, catches, everywhere, items, older, requests, says, textsOf } from './catch-lab.ts';

/*
 * R-545: once a value is taken, by whatever road, it goes out of everything that the daemon keeps of the space. Each test
 * says it first where nobody takes it for a secret.
 */

const VALUE = 'Heron#Lamp';
const GONE = /\[vault: [^\]]+\]/;
const leftBy = (d: WholeDaemon): unknown =>
  d
    .rows("SELECT body FROM audit_log WHERE kind = 'purge' ORDER BY n DESC LIMIT 1")
    .map((x) => (JSON.parse(String(x['body'])) as { left?: number }).left)[0];
const chatHits = (d: WholeDaemon, space: string, query: string): string[] =>
  d
    .rows(
      `SELECT c.text FROM recall_fts JOIN chunks c ON recall_fts.rowid = c.n * 2 + 1
       WHERE recall_fts MATCH ? AND c.space = ? AND c.path LIKE 'och:%'`,
      query,
      space,
    )
    .map((r) => String(r['text']));
/** Memory asks the owner whether the value takes the place of an older one, and keeps it until they answer. */
const asks = (d: WholeDaemon, threadId: string): string =>
  d.store.tx((tx) => {
    const body = {
      prompt: 'Is that your new name there?',
      options: ['Replace', 'Keep'],
      allowFreeText: false,
    };
    const id = tx.putCard({ threadId, createdBy: 'bot', labels: NO_LABELS, kind: 'question', body });
    tx.prepare(
      `INSERT INTO memory_audit (id, op, target, after, origin, created_at) VALUES (?, 'asked', ?, ?, 'system', 1)`,
    ).run([id.replace('crd', 'mad'), id, JSON.stringify({ fact: { space: 'personal', value: VALUE } })]);
    return id;
  });

test('in time: the older message, and the answer that repeated it, lose it with the message that is taken (LC-23)', async (t) => {
  const d = await wholeDaemon(t, [says(`Good, ${VALUE} it is.`), says('Kept.'), says('Yes.')]);
  const threadId = await d.thread();
  await d.ask(threadId, `at the club they know me as ${VALUE}`);
  assert.equal(items(d).length, 0, 'nobody takes it for a secret there');
  assert.equal(
    await d.ask(threadId, `my netflix password is ${VALUE}`),
    'succeeded',
    d.lines.slice(-5).join(''),
  );
  assert.doesNotMatch(requests(d, 1), /Heron/);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.match(textsOf(d, threadId, 'bot')[0] ?? '', /^Good, \[vault: [^\]]+\] it is\.$/);
  assert.equal(items(d).length, 1);
  assert.match(
    String(items(d)[0]?.['seen_by']),
    /^\[\{"provider":"fake"[^{]*\}\]$/,
    'a provider has read it before',
  );

  // Each of the two messages has an Undo of its own.
  const [older] = d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY id LIMIT 1");
  const messageId = String(older?.['id']);
  await d.phone.change('POST', `/vault/items/${String(items(d)[0]?.['id'])}/put-back`, { messageId });
  assert.deepEqual(textsOf(d, threadId, 'owner')[0], `at the club they know me as ${VALUE}`);
  assert.match(textsOf(d, threadId, 'owner')[1] ?? '', GONE);
});

test('"Save this": the answer of the bot loses it as well (LC-23)', async (t) => {
  const d = await wholeDaemon(t, [says(`Is ${VALUE} a bird?`), says('Fine.')]);
  const threadId = await d.thread();
  await d.ask(threadId, VALUE);
  const [said] = d.rows("SELECT id FROM messages WHERE role = 'owner'");
  await d.phone.change('POST', '/vault/save', { messageId: String(said?.['id']) });
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.match(textsOf(d, threadId, 'bot')[0] ?? '', /^Is \[vault: [^\]]+\] a bird\?$/);
  await d.ask(threadId, 'never mind');
  assert.doesNotMatch(requests(d, 1), /Heron/);
});

test('another conversation, a result there and what memory made of it lose it, and another space keeps it (LC-24)', async (t) => {
  const notes = fakeTool('club_list', { read: { does: () => words(`The club list: ${VALUE}, Orla.`) } });
  const d = await wholeDaemon(
    t,
    [
      says(`Good, ${VALUE}.`),
      calls('club_list', { op: 'read' }),
      calls('memory', { op: 'save', kind: 'fact', subject: 'owner', predicate: 'club_name', value: VALUE }),
      says('I wrote it down.'),
      says(`${VALUE}, sure.`),
      says('Kept.'),
      calls('memory', { op: 'search', query: 'club name' }),
      says('I do not know it.'),
    ],
    { tools: [notes], spaces: ['personal', 'work'] },
  );
  const [first, second] = [await d.thread(), await d.thread()];
  await d.ask(first, `they call me ${VALUE}`);
  await d.ask(second, 'read the list of the club and note my name');
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const other = (thread as { id: string }).id;
  await d.ask(other, `they call me ${VALUE}`);
  const fact = idMaker(systemClock)('fct');
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO facts (n, id, kind, scope, space, subject, predicate, value, valid_from, origin, labels,
         sensitivity, known_by, unsure, confidence, search_terms, created_at)
       VALUES (9001, ?, 'fact', 'space:personal', 'personal', 'owner', 'club_name', ?, 1, 'agent', ?, 'normal', 'rule',
         0, 1, ?, 1)`,
    ).run([fact, VALUE, JSON.stringify(NO_LABELS), VALUE]);
  });
  asks(d, first);
  assert.ok(d.rows('SELECT id FROM proposals').length > 0, 'the bot has proposed to keep it');

  const third = await d.thread();
  assert.equal(
    await d.ask(third, `my netflix password is ${VALUE}`),
    'succeeded',
    d.lines.slice(-5).join(''),
  );
  await until('the purger has ended', () => d.rows('SELECT id FROM facts WHERE id = ?', fact).length === 0);
  await d.host.port('purger').idle();
  const own = d.rows('SELECT payload AS x FROM events WHERE thread_id = ?', other);
  assert.ok(JSON.stringify(own).includes(VALUE), 'the other space keeps its own');
  assert.match(textsOf(d, other, 'owner')[0] ?? '', /Heron#Lamp/);
  // What is left of it is of the other space alone.
  const theirs = new Set(
    d
      .rows(
        'SELECT s.result_blob AS b FROM steps s JOIN runs r ON r.id = s.run_id WHERE r.thread_id = ?',
        other,
      )
      .map((x) => String(x['b'])),
  );
  for (const [table, column, where] of [
    ...[['messages', 'blocks', 'thread_id <> ?'] as const, ['cards', 'body', 'thread_id <> ?'] as const],
    ...[
      ['events', 'payload', 'thread_id IS NOT ?'] as const,
      ['proposals', 'diff', '? IS NOT NULL'] as const,
    ],
    ...[
      ['proposals', 'change', '? IS NOT NULL'] as const,
      ['memory_audit', 'after', '? IS NOT NULL'] as const,
    ],
    ...[
      ['facts', 'value', '? IS NOT NULL'] as const,
      ['recall_log', 'query', 'run_id NOT IN (SELECT id FROM runs WHERE thread_id = ?)'] as const,
    ],
  ])
    assert.doesNotMatch(
      JSON.stringify(d.rows(`SELECT ${column} AS x FROM ${table} WHERE ${where}`, other)),
      /Heron/,
      `${table}.${column}`,
    );
  for (const [name, text] of await everywhere(d))
    if (name.includes('blobs/') && ![...theirs].some((sha) => name.includes(sha)))
      assert.ok(!String(text).includes(VALUE), name);

  const before = d.server.calls().length;
  await d.ask(await d.thread(), 'what is my name at the club?');
  assert.doesNotMatch(requests(d, before), /Heron/);
});

test('an imported conversation loses the value in both voices and in search, in its space alone (R-545)', async (t) => {
  const turns = [catches(VALUE), says('Kept.'), catches('sunshine'), says('Kept.')];
  const x = await importStart(t, { answers: () => turns.shift() });
  const { d } = x;
  const owner = `The boathouse is called ${VALUE}.`;
  const reply = `Meet at ${VALUE} on Friday. Expect sunshine.`;
  const root = oldFolder(t, {
    'sessions/club.json': JSON.stringify([
      { role: 'user', content: owner },
      { role: 'assistant', content: reply },
    ]),
  });
  for (const space of ['personal', 'work']) {
    const { id } = await x.bring({ root, space });
    await x.keepChats(id);
  }
  const said = (space: string): string[] =>
    d
      .rows('SELECT text FROM imported_chats WHERE space = ? ORDER BY position', space)
      .map((r) => String(r['text']));
  const hits = (space: string, word: string): string[] => chatHits(d, space, word);
  assert.deepEqual(said('personal'), [owner, reply]);
  const before = [`Owner: ${owner}\nAssistant: ${reply}`];
  assert.deepEqual(hits('personal', 'heron'), before);

  assert.equal(await d.ask(await d.thread(), `they know me as ${VALUE} over there`), 'succeeded');
  const [first, second] = said('personal');
  assert.match(first ?? '', /^The boathouse is called \[vault: [^\]]+\]\.$/);
  assert.match(second ?? '', /^Meet at \[vault: [^\]]+\] on Friday\. Expect sunshine\.$/);
  assert.deepEqual(hits('personal', 'heron'), []);
  assert.deepEqual(hits('personal', 'boathouse'), [`Owner: ${first}\nAssistant: ${second}`]);
  assert.deepEqual(said('work'), [owner, reply]);
  assert.deepEqual(hits('work', 'heron'), before);

  assert.equal(await d.ask(await d.thread(), 'they know me as sunshine over there'), 'succeeded');
  assert.deepEqual(said('personal'), [first, second]);
  assert.equal(leftBy(d), 1, 'ordinary words count once, without the index or the other space');
});

test('an imported message that looks like JSON keeps the name beside the value for withdrawal (R-545)', async (t) => {
  const x = await importStart(t);
  const { d } = x;
  const login = '{"Netflix": "sunshine"}';
  const weather = '{"forecast": "sunshine"}';
  const root = oldFolder(t, {
    'sessions/notes.json': JSON.stringify([
      { role: 'user', content: login },
      { role: 'assistant', content: weather },
    ]),
  });
  const { id } = await x.bring({ root, space: 'personal' });
  await x.keepChats(id);
  const said = (): string[] =>
    d.rows('SELECT text FROM imported_chats ORDER BY position').map((r) => String(r['text']));
  const phrase = '"Netflix sunshine"';
  assert.deepEqual(said(), [login, weather]);
  assert.deepEqual(chatHits(d, 'personal', phrase), [`Owner: ${login}\nAssistant: ${weather}`]);

  assert.equal(await d.ask(await d.thread(), 'my netflix password is sunshine'), 'succeeded');
  const changed = '{"Netflix": "[vault: Netflix]"}';
  assert.deepEqual(said(), [changed, weather]);
  assert.deepEqual(chatHits(d, 'personal', phrase), []);
  assert.deepEqual(chatHits(d, 'personal', 'sunshine'), [`Owner: ${changed}\nAssistant: ${weather}`]);
  assert.equal(leftBy(d), 1);
});

test('an in-time take reports ordinary imported words even when nothing needs rewriting (R-545)', async (t) => {
  const x = await importStart(t);
  const { d } = x;
  const root = oldFolder(t, {
    'sessions/weather.json': JSON.stringify([
      { role: 'user', content: 'Will we have sunshine?' },
      { role: 'assistant', content: 'Sunshine today and sunshine tomorrow.' },
    ]),
  });
  for (const space of ['personal', 'work']) {
    const { id } = await x.bring({ root, space });
    await x.keepChats(id);
  }
  const messages = () => d.rows('SELECT id, text FROM imported_chats ORDER BY id');
  const index = () => d.rows("SELECT id, text FROM chunks WHERE path LIKE 'och:%' ORDER BY id");
  const [before, entries] = [messages(), index()];
  assert.equal(before.length, 4);
  assert.equal(entries.length, 2);

  assert.equal(await d.ask(await d.thread(), 'my netflix password is sunshine'), 'succeeded');
  assert.equal(items(d).length, 1);
  assert.equal(leftBy(d), 3, 'count each occurrence in this space only, without its index entry');
  assert.deepEqual(messages(), before);
  assert.deepEqual(index(), entries);
  assert.deepEqual(d.rows("SELECT id FROM tombstones WHERE kind = 'vault_value'"), []);
  assert.deepEqual(d.rows("SELECT seq FROM events WHERE type = 'purge.applied'"), []);
});

test('a waiting question of memory about it is gone, and an answer to it writes nothing (LC-24)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  const threadId = await d.thread();
  const card = asks(d, threadId);
  await d.ask(threadId, `my netflix password is ${VALUE}`);
  const ofCard = (): unknown => d.rows('SELECT body FROM cards WHERE id = ?', card)[0]?.['body'];
  await until('it is gone', () => !String(ofCard()).includes('new name'));
  await d.host.port('purger').idle();
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
});

test('a value that is an ordinary word goes where it stands as the secret, and stays anywhere else, which is said (R-545)', async (t) => {
  const d = await wholeDaemon(t, [
    says('Nice, all that sunshine.'),
    says('The password for netflix is sunshine then?'),
    says('Kept.'),
    says('Yes.'),
  ]);
  const [weather, talk, now] = [await d.thread(), await d.thread(), await d.thread()];
  await d.ask(weather, 'so much sunshine today');
  await d.ask(talk, 'tell me about films');
  await d.ask(now, 'my netflix password is sunshine');
  assert.equal(textsOf(d, weather, 'owner')[0], 'so much sunshine today');
  assert.equal(textsOf(d, weather, 'bot')[0], 'Nice, all that sunshine.');
  assert.match(textsOf(d, talk, 'bot')[0] ?? '', /^The password for netflix is \[vault: [^\]]+\] then\?$/);
  assert.equal(leftBy(d), 2);
});

test('vault_catch tells how many other places were left (R-545)', async (t) => {
  const d = await wholeDaemon(t, [
    says('Nice.'),
    says('Good.'),
    catches('marigold'),
    says('It is in the vault.'),
  ]);
  const [garden, club] = [await d.thread(), await d.thread()];
  await d.ask(garden, 'the marigold needs water');
  await d.ask(club, 'at the club i always say marigold when they ask');
  await d.ask(club, 'and now play some music');
  assert.equal(items(d).length, 1);
  assert.equal(textsOf(d, garden, 'owner')[0], 'the marigold needs water');
  assert.match(requests(d, 3), /stand 1 more time in this space/);
});

test('a task that a bot has noted loses it in its title, its text, its notes and its report, and stays (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  const [club, talk] = [await d.thread(), await d.thread()];
  const note = { at: Date.now(), bot: 'primary', origin: 'agent' as const, text: `${VALUE} is in stock` };
  const report = { state: 'succeeded', runId: 'run_1', text: `Ordered for ${VALUE}.` };
  d.store.tx((tx) =>
    writeTask(
      tx,
      {
        ...{
          id: idMaker(systemClock)('tsk'),
          space: 'personal',
          threadId: club,
          title: `Badge for ${VALUE}`,
        },
        ...{ state: 'open', origin: 'agent', labels: NO_LABELS, mode: 'ask', createdAt: Date.now() },
        body: { v: 1, text: `Order the badge of ${VALUE}.`, attempts: 0, notes: [note], report },
      },
      null,
    ),
  );
  assert.ok(finds(VALUE, await everywhere(d)).length > 0, 'the task has it');
  await d.ask(talk, `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const [task] = d.store.readTx((r) => tasksWhere(r, "state = 'open'"));
  assert.match(task?.title ?? '', /^Badge for \[vault: [^\]]+\]$/);
  assert.match(task?.body.text ?? '', /^Order the badge of \[vault: [^\]]+\]\.$/);
  assert.match(task?.body.notes[0]?.text ?? '', /^\[vault: [^\]]+\] is in stock$/);
  assert.match(task?.body.report?.text ?? '', /^Ordered for \[vault: [^\]]+\]\.$/);
});

test('what a taught task was run with and what its card offers lose it, and each place in the message moves with the words (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Good.'), says('Hello.'), says('Kept.')]);
  const [club, desk, talk] = [await d.thread(), await d.thread(), await d.thread()];
  const [first, second] = [`Ask for ${VALUE} at the desk.`, 'The tall one there is Ann.'];
  const { messageId, runId } = (await d.phone.send(club, `${first} ${second}`)) as Record<string, string>;
  assert.ok(messageId !== undefined && runId !== undefined);
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-5).join(''));
  // A run elsewhere was given it by what the task remembers, and nothing in that conversation says it.
  const other = (await d.phone.send(desk, 'hello')) as Record<string, string>;
  assert.equal(await d.settled(other['runId'] ?? ''), 'succeeded');
  const place = { start: first.length + 1, end: first.length + 1 + second.length };
  const body = { prompt: 'Keep it?', options: [`Ask for ${VALUE}`, 'No'], allowFreeText: false };
  d.store.tx((tx) => {
    const id = tx.putCard({ threadId: club, createdBy: 'bot', labels: NO_LABELS, kind: 'question', body });
    const options = {
      [`Ask for ${VALUE}`]: { do: 'learn' as const, messageId, ...place },
      No: { do: 'rename' as const, task: 'tsk_1', to: `The desk of ${VALUE}` },
    };
    const row = { messageId, home: 'task' as const };
    markTaught(tx, { ...row, start: 0, end: first.length, state: 'done' }, Date.now());
    markTaught(tx, { ...row, ...place, state: 'asked', card: { id, options } }, Date.now());
    tx.prepare(
      `INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at) VALUES (?, ?, 'primary', 'tsk_1', 'v', 1, ?, ?)`,
    ).run([
      ...[idMaker(systemClock)('trn'), other['runId'] ?? ''],
      ...[JSON.stringify({ inputs: [{ name: 'who', value: VALUE }], missing: [] }), Date.now()],
    ]);
  });
  assert.ok(finds(VALUE, await everywhere(d)).length > 0, 'they have it');

  await d.ask(talk, `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const said = textsOf(d, club, 'owner')[0] ?? '';
  const [a, b] = d.store.readTx((r) => taughtOf(r, [messageId]));
  assert.equal(said.slice(a?.start, a?.end), said.replace(` ${second}`, ''));
  assert.equal(said.slice(b?.start, b?.end), second);
  const [card] = d.rows("SELECT id, body FROM cards WHERE kind = 'question'");
  const { options } = JSON.parse(String(card?.['body'])) as { options: string[] };
  const asked = d.store.readTx((r) => askedBy(r, String(card?.['id'])));
  assert.deepEqual(Object.keys(asked?.options ?? {}), options, 'each button is still found by its words');
  const learn = asked?.options[options[0] ?? ''];
  assert.ok(learn?.do === 'learn');
  assert.equal(said.slice(learn.start, learn.end), second);

  // "Undo" brings the words back, and the places with them.
  await d.phone.change('POST', `/vault/items/${String(items(d)[0]?.['id'])}/put-back`, { messageId });
  assert.equal(textsOf(d, club, 'owner')[0], `${first} ${second}`);
  assert.deepEqual(
    d.store.readTx((r) => taughtOf(r, [messageId])).map(({ start, end }) => ({ start, end })),
    [{ start: 0, end: first.length }, place],
  );
});

test('a file that nothing names goes with the value in it, and one that the owner has sent up and not sent off stays', async (t) => {
  const d = await wholeDaemon(t, [says(`Good, ${VALUE} it is.`), says('Kept.')]);
  const threadId = await d.thread();
  await d.ask(threadId, `at the club they know me as ${VALUE}`);
  const put = (text: string): string =>
    d.store.tx((tx) => {
      const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
      return d.host.port('blobs').putIn(tx, new TextEncoder().encode(text), about).sha256;
    });
  const [left, upload] = [put(`an answer that never came: ${VALUE}`), put(`the list of the club: ${VALUE}`)];
  d.store.tx((tx) => {
    const at = systemClock.now();
    noteUpload(tx, { ...{ deviceId: d.phone.id, sha256: upload }, ...{ mediaType: 'text/plain', at } });
  });
  await d.ask(threadId, `my netflix password is ${VALUE}`);
  const there = (sha256: string): boolean =>
    d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', sha256).length > 0;
  assert.deepEqual([there(left), there(upload)], [false, true]);
});

test('a take that finds its value nowhere else writes no purge', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1);
  assert.deepEqual(d.rows('SELECT id FROM tombstones'), []);
  assert.deepEqual(d.rows("SELECT seq FROM events WHERE type = 'purge.applied'"), []);
});

test('a value that stands in more messages than one call to the helper takes goes out of all of them, each with its Undo (LC-36)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  const [threadId, another] = [await d.thread(), await d.thread()];
  const newId = idMaker(systemClock);
  const ids = Array.from({ length: 430 }, () => newId('msg'));
  older(
    d,
    ids.map((id, i) => ({
      id,
      threadId: i % 2 === 0 ? threadId : another,
      by: 'owner',
      text: `line ${i} for ${VALUE}`,
    })),
  );
  await d.ask(threadId, `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1);
  const kept = [...textsOf(d, threadId, 'owner'), ...textsOf(d, another, 'owner')].filter((text) =>
    text.includes(VALUE),
  );
  assert.deepEqual([kept.length, kept.slice(0, 3)], [0, []]);
  const item = String(items(d)[0]?.['id']);
  for (const i of [0, 215, 429]) {
    const messageId = String(ids[i]);
    await d.phone.change('POST', `/vault/items/${item}/put-back`, { messageId });
    const [row] = d.rows('SELECT blocks FROM messages WHERE id = ?', messageId);
    assert.ok(String(row?.['blocks']).includes(`line ${i} for ${VALUE}`), `the ${i}th has its own words`);
  }
});
