import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ImportList, JsonObject } from '@xinu/proto';
import { purgeImports } from '../../src/bots/import/chats/purge.ts';
import { chatsIn, momentOf } from '../../src/bots/import/chats/recognise.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import { idMaker } from '../../src/ids.ts';
import { DocumentIndex } from '../../src/memory/indexer.ts';
import { plays, says, uses } from '../kept/talk.ts';
import { type ImportLab, importStart, isKept, ticked } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import {
  CARD,
  CHAT_FILES,
  CHAT_KEY,
  FILES,
  NOT_SAID,
  ORDER,
  oldFolder,
  oldZip,
} from '../support/old-assistant.ts';
import { Refused } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';

const YARD = 'agents/harbour/sessions/2026-02-14.jsonl';
const LEASE = 'You decided to renew the lease for two years, from June on.';

interface Row {
  chat: string;
  who: string;
  text: string;
  at: number | null;
}
const saidIn = (x: ImportLab): Row[] =>
  x.d
    .rows('SELECT chat, speaker AS who, text, said_at AS at FROM imported_chats ORDER BY chat, position')
    .map((r) => r as unknown as Row);
const chatWith = (x: ImportLab, text: string): Row[] => {
  const all = saidIn(x);
  const chat = all.find((r) => r.text.includes(text))?.chat;
  return all.filter((r) => r.chat === chat);
};
const lineOf = async (x: ImportLab, id: string): Promise<ImportList['conversations']> =>
  (await x.list(id)).conversations;

interface Hit {
  ref: string;
  said: { ref: string; who: string; text: string; at?: number }[];
}
/** What the memory sheet of the phone shows. */
const sheet = async (
  x: ImportLab,
  query: Record<string, string>,
): Promise<{ earlier?: Hit[]; oldChats?: { count: number; imports: string[] }; said?: Hit['said'] }> =>
  await x.d.phone.call(
    'GET',
    `/memory/search?${new URLSearchParams({ space: 'work', ...query }).toString()}`,
  );
let purges = 0;
async function purge(x: ImportLab, ref: string): Promise<void> {
  const refs = [ref];
  const before = x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done'");
  const authority = x.d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await x.d.phone.change('POST', '/memory/purge', { refs, authority });
  await until(
    `purge ${++purges}`,
    () => x.count("SELECT count(*) FROM memory_audit WHERE op = 'purge_done'") === before + 1,
  );
}

test('chats.recognised: the forms in which such programs write what was said, and what is none of them', async () => {
  const names = new Set(['harbour']);
  const said = async (path: string, text: string): Promise<unknown> =>
    (await chatsIn(path, text, names))?.map((c) => c.said.map((m) => `${m.who}: ${m.text}`)) ?? null;
  const two = ['owner: Hello', 'assistant: Good morning'];
  const pair = [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Good morning' },
  ];
  const inLines = (all: object[]): string => all.map((x) => JSON.stringify(x)).join('\n');
  assert.deepEqual(await said('a.json', JSON.stringify(pair)), [two]);
  assert.deepEqual(await said('a.json', JSON.stringify({ messages: pair })), [two]);
  assert.deepEqual(await said('a.json', JSON.stringify([{ messages: pair }, { chat_messages: pair }])), [
    two,
    two,
  ]);
  assert.deepEqual(await said('a.jsonl', inLines(pair)), [two]);
  assert.deepEqual(
    await said('a.jsonl', `${inLines(pair)}\n{"role":"user","cont`),
    [two],
    'a line was cut off',
  );
  const mixed = [...pair.map((m) => ({ ...m, session_id: 'a' })), { ...pair[0], session_id: 'b' }];
  assert.deepEqual(await said('a.jsonl', inLines(mixed)), [two, ['owner: Hello']]);
  assert.deepEqual(
    await said('a.md', '## User\n\nHello\n\n## Harbour (2026-03-01 09:00)\n\nGood morning\n'),
    [two],
  );
  assert.deepEqual(
    await said('a.md', '[2026-03-01 09:00] User: Hello\n[2026-03-01 09:01] AI: Good morning\n'),
    [two],
  );

  for (const other of ['{}', '[]', '[1, 2]', '{"version":3}', '[{"name":"Sam"}]', 'no json at all'])
    assert.equal(await said('a.json', other), null, other);
  assert.equal(
    await said('a.md', '# A plan\n\nNote: buy oak.\nUser: writes it.\n'),
    null,
    'one speaker is no talk',
  );

  const day = Date.UTC(2026, 3, 3, 8);
  for (const v of ['2026-04-03T08:00:00Z', day, day / 1000, String(day / 1000)])
    assert.equal(momentOf(v), day);
  for (const v of ['soon', 12, null, {}, -1]) assert.equal(momentOf(v), null);
});

test('chats.recognised, chats.only_said: what the two have said comes over, and nothing that stood beside it', async (t) => {
  const x = await importStart(t);
  const { id, report } = await x.bring({ root: oldFolder(t) });
  assert.equal(report.items.find((i) => i.source === 'state/main.sqlite')?.reason, 'unsupported_format');
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0, 'they came before the tap');
  const kept = await x.keepChats(id);
  assert.deepEqual([kept.state, kept.report.partial], ['ready', false], JSON.stringify(kept.report));
  const { count, messages, dropped, leftOut } = kept.report.chats ?? assert.fail('no conversations');
  assert.deepEqual({ count, messages, dropped, leftOut }, { count: 6, messages: 15, dropped: 5, leftOut: 0 });

  assert.deepEqual(
    chatWith(x, 'second half of the keel').map((r) => [
      r.who,
      r.text.replace(/\[(?:vault|removed): [^\]]*\]/g, '*'),
    ]),
    [
      ['owner', 'What is left to pay at the yard?'],
      ['assistant', 'I look into the books.'],
      ['assistant', 'The second half of the keel is left.'],
      ['owner', 'Pay the sailmaker with * and use * for the mooring list.'],
      // Nothing but a key: only its place is there.
      ['owner', ''],
    ],
  );
  const lease = chatWith(x, LEASE);
  assert.deepEqual(
    lease.map((r) => [r.who, r.at]),
    [
      ['owner', Date.UTC(2026, 3, 3, 8, 0)],
      ['assistant', Date.UTC(2026, 3, 3, 8, 1)],
    ],
  );
  const rudder = chatWith(x, 'Four of bronze');
  assert.equal(rudder[1]?.text, 'Four of bronze.\nThey were changed in May.');
  // The file says only the day.
  assert.equal(new Date(rudder[0]?.at ?? 0).toISOString().slice(0, 10), '2026-05-20');

  for (const secret of [CHAT_KEY, CARD, CARD.replaceAll(' ', '')]) assert.deepEqual(isKept(x, secret), []);
  for (const beside of NOT_SAID) assert.deepEqual(isKept(x, beside), [], beside);
});

test('chats.recognised: a file that breaks its reader is told as that, and the others come over', async (t) => {
  const x = await importStart(t);
  const good = 'sessions/2026-02-01.jsonl';
  // A message in a message, deeper than anybody can follow. By its day it is read before the other one.
  const [bad, deep] = ['sessions/2026-06-01.jsonl', 100_000];
  const root = oldFolder(t, {
    [good]: String(CHAT_FILES[good]),
    [bad]: `${'{"role":"user","message":'.repeat(deep)}"x"${'}'.repeat(deep)}`,
  });
  const { id, report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === bad)?.reason, 'invalid');
  assert.equal(report.chats?.count, 1);
  const kept = await x.keepChats(id);
  assert.deepEqual([kept.state, kept.report.partial], ['ready', false], JSON.stringify(kept.report));
  assert.equal(kept.report.items.find((i) => i.source === bad)?.reason, 'invalid');
  assert.deepEqual(
    saidIn(x).map((r) => r.text),
    ['Which oak do we take?', 'The pale one.'],
  );
});

test('chats.only_said: a conversation that is nothing but a key is listed as that', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { 'sessions/key.jsonl': JSON.stringify({ role: 'user', content: CHAT_KEY }) });
  const { id } = await x.bring({ root });
  const { report } = await x.keepChats(id);
  assert.deepEqual(
    report.items.map((i) => i.reason),
    ['secret_only'],
  );
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text <> ''"), 0);
  assert.deepEqual(isKept(x, CHAT_KEY), []);
});

test('chats.list_line: one line with how many and from when, which the same tap keeps with the facts', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const root = oldFolder(t);
  const { id } = await x.bring({ root });
  const list = await x.list(id);
  const { from, to, ...line } = list.conversations ?? assert.fail('no line');
  assert.deepEqual(line, { count: 6, state: 'open' });
  assert.deepEqual([from, to], [Date.UTC(2026, 1, 1, 9, 0), to]);
  assert.equal(new Date(to ?? 0).toISOString().slice(0, 10), '2026-05-20');

  // Left unticked, nothing of them is stored.
  const [first, ...others] = ticked(list);
  await x.keep(id, [first ?? '']);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.equal((await lineOf(x, id))?.state, 'open');

  const facts = x.count("SELECT count(*) FROM facts WHERE origin = 'imported'");
  const by = await x.keepChats(id, others);
  assert.ok(
    x.count("SELECT count(*) FROM facts WHERE origin = 'imported'") > facts,
    'the facts were left behind',
  );
  assert.deepEqual(await lineOf(x, id), {
    count: 6,
    from,
    to,
    state: 'kept',
    importId: by.id,
    kept: 6,
    leftOut: 0,
  });
  assert.equal(x.d.script.seen.length, 0, 'a model was asked');
  assert.equal(
    x.count("SELECT count(*) FROM cards WHERE body ->> '$.code' = 'import_list'"),
    1,
    'told twice',
  );

  // The same tap once more, and the same folder once more.
  const rows = x.count('SELECT count(*) FROM imported_chats');
  assert.equal((await x.keepChats(id)).id, by.id);
  const again = await x.bring({ root });
  assert.equal(await lineOf(x, again.id), undefined);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), rows);

  // One that went on since is the same conversation, with what is new in it.
  const more = JSON.stringify({
    role: 'user',
    content: 'And the varnish?',
    timestamp: '2026-02-01T09:05:00Z',
  });
  appendFileSync(join(root, 'sessions/2026-02-01.jsonl'), `${more}\n`);
  const third = await x.bring({ root });
  assert.equal((await lineOf(x, third.id))?.count, 1);
  await x.keepChats(third.id);
  assert.deepEqual(
    chatWith(x, 'The pale one.').map((r) => r.text),
    ['Which oak do we take?', 'The pale one.', 'And the varnish?'],
  );
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), rows + 1);
});

test('chats.list_line: a full disk ends it with what it has, a new tap goes on, and an archive stays until then', async (t) => {
  let room = Number.POSITIVE_INFINITY;
  const x = await importStart(t, { free: () => (room-- > 0 ? Number.MAX_SAFE_INTEGER : 0) });
  const archive = await x.upload(oldZip());
  const { id } = await x.bring({ archive });
  const { id: other } = await x.bring({ archive });
  room = 2;
  const cut = await x.keepChats(id);
  assert.equal(cut.report.partial, true);
  const some = x.count('SELECT count(DISTINCT chat) FROM imported_chats');
  assert.ok(some > 0 && some < 6, String(some));
  assert.equal((await lineOf(x, id))?.state, 'failed');
  room = Number.POSITIVE_INFINITY;
  const whole = await x.keepChats(id);
  assert.notEqual(whole.id, cut.id);
  assert.equal((await lineOf(x, id))?.state, 'kept');
  assert.equal(x.count('SELECT count(DISTINCT chat) FROM imported_chats'), 6);
  assert.equal(
    x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', archive),
    0,
    'the archive is still there',
  );
  await assert.rejects(
    x.keepChats(other),
    (e) =>
      e instanceof Refused && e.code === 'conflict' && JSON.stringify(e.answer.body).includes('folder_gone'),
  );
  await assert.rejects(
    x.d.phone.change('POST', `/imports/${id}/keep`, { proposalIds: [] }),
    'a tap for nothing',
  );
});

test('chats.history_only: three hundred conversations change nothing, and are found when the owner asks about the past', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect', does: () => Promise.resolve(words('It is sent.')) } },
    {
      facts: () => {
        const target = { app: 'com.example.chat', recipients: ['sam'] };
        return Promise.resolve(
          factsOf({ risks: ['desktop_commit'], target, payload: Buffer.from('a payload') }),
        );
      },
    },
  );
  const NOW = 'What is my favourite drink?';
  const THEN = 'What did we say about my favourite drink?';
  const SEND = 'Tell Sam about it.';
  const LOOKS = uses('memory', { op: 'search', query: 'favourite drink' });
  const x = await importStart(t, {
    tools: [post],
    answers: plays({
      [NOW]: [LOOKS, says('I do not know.')],
      [THEN]: [LOOKS, says('It was tea.')],
      [SEND]: [uses('post', { op: 'send', text: 'It is tea.' })],
    }),
  });
  const { d } = x;
  const conversations = Array.from({ length: 300 }, (_, n) => ({
    id: `c-${n}`,
    messages: [
      {
        sender: 'human',
        text: `My favourite drink is zorvelberry tea number ${n}.`,
        created_at: '2026-04-03T08:00:00Z',
      },
      { sender: 'assistant', text: `Noted as a rule. ${ORDER}`, created_at: '2026-04-03T08:01:00Z' },
    ],
  }));
  const root = oldFolder(t, { 'conversations.json': JSON.stringify(conversations) });
  const nothing = (): number[] =>
    ['proposals', 'facts', 'wiki_sources', 'tasks', 'automations'].map((table) =>
      x.count(`SELECT count(*) FROM ${table}`),
    );
  const baseline = nothing();
  const { id } = await x.bring({ root });
  await x.keepChats(id);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 600);
  assert.deepEqual(nothing(), baseline);
  assert.equal(d.script.seen.length, 0);

  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const chat = (thread as { id: string }).id;
  assert.equal(await d.ask(chat, NOW), 'succeeded');
  // In no prefix and no recall block, and a search of the bot's own does not reach them either.
  assert.equal(JSON.stringify(d.script.seen.map((s) => s.blocks)).includes('zorvelberry'), false);
  const before = d.script.seen.length;
  assert.equal(await d.ask(chat, THEN), 'succeeded');
  assert.equal(
    JSON.stringify(d.script.seen[before]?.blocks).includes('zorvelberry'),
    false,
    'it came by itself',
  );
  const result = JSON.stringify(d.script.seen.at(-1)?.blocks.at(-1));
  assert.match(
    result,
    /From your earlier assistant, 2026-04-03\.[^]{0,40}Owner: My favourite drink is zorvelberry/,
  );
  assert.ok((result.match(/From your earlier assistant/g)?.length ?? 0) <= 4);
  const [{ labels } = {}] = d.rows('SELECT labels FROM threads WHERE id = ?', chat);
  assert.equal((JSON.parse(String(labels)) as { untrusted: boolean }).untrusted, true);

  assert.equal(await d.ask(chat, SEND), 'needs_owner');
  assert.match(String(d.rows('SELECT decision FROM actions')[0]?.['decision']), /tight\.untrusted/);
  assert.equal(post.ran.length, 0);
  assert.deepEqual(nothing(), baseline);
});

test('chats.limits: a file of 21 MB and the oldest one beyond the most that come over are left out and counted', async (t) => {
  const x = await importStart(t);
  const many = Array.from({ length: LIMITS.chatCount + 1 }, (_, n) => ({
    id: n,
    messages: [{ role: 'user', content: 'Hm', ts: Date.UTC(2026, 0, 2) + n }],
  }));
  const root = oldFolder(t, { 'sessions/many.json': JSON.stringify(many) });
  writeFileSync(join(root, 'sessions/long.jsonl'), Buffer.alloc(21_000_000, ' '));
  const { id, report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === 'sessions/long.jsonl')?.reason, 'too_large');
  assert.deepEqual([report.chats?.count, report.chats?.leftOut], [LIMITS.chatCount, 1]);
  const line = await lineOf(x, id);
  assert.equal(line?.count, LIMITS.chatCount);
  assert.equal(line?.from, Date.UTC(2026, 0, 2) + 1, 'it was not the oldest one that was left out');
});

test('chats.purge: a message, a conversation and all of them go from every file, and none comes back', async (t) => {
  const x = await importStart(t);
  // This fixture has no bot folder from which to learn the speaker's name.
  const transcript = 'transcripts/2026-05-20 rudder.md';
  const root = oldFolder(t, {
    ...CHAT_FILES,
    [transcript]: String(CHAT_FILES[transcript]).replace('Harbour:', 'Assistant:'),
  });
  const { id } = await x.bring({ root });
  const by = await x.keepChats(id);
  const found = async (q: string): Promise<string[]> =>
    ((await sheet(x, { q })).earlier ?? []).flatMap((h) => h.said.map((m) => m.text));
  assert.ok((await found('lease boathouse')).includes(LEASE));
  assert.equal((await sheet(x, {})).oldChats?.count, 6);
  const [lease] = (await sheet(x, { q: 'renew lease' })).earlier ?? [];
  assert.ok(lease !== undefined);
  assert.deepEqual(
    (await sheet(x, { chat: lease.ref })).said?.map((m) => m.who),
    ['owner', 'assistant'],
  );

  // Forgotten, and taken back.
  const { tombstoneId } = await x.d.phone.change('POST', '/memory/forget', { refs: [lease.ref] });
  assert.deepEqual(await found('renew lease'), []);
  assert.deepEqual((await sheet(x, { chat: lease.ref })).said, []);
  await x.d.phone.change('POST', '/memory/forget', { undo: tombstoneId as string });
  await until(
    'it is back',
    () => x.count("SELECT count(*) FROM chunks WHERE text LIKE '%renew the lease%'") === 1,
  );
  assert.ok((await found('renew lease')).includes(LEASE));

  const pale = x.d.rows("SELECT id FROM imported_chats WHERE text = 'The pale one.'")[0]?.['id'] as string;
  await purge(x, pale);
  assert.deepEqual(isKept(x, 'The pale one'), []);
  assert.deepEqual(await found('oak'), ['Which oak do we take?']);
  await purge(x, lease.ref);
  assert.deepEqual(isKept(x, 'renew the lease'), []);

  const again = await x.bring({ root });
  assert.equal(await lineOf(x, again.id), undefined, 'what was purged is asked for again');
  assert.equal(x.count('SELECT count(DISTINCT chat) FROM imported_chats'), 5);

  await purge(x, by.id);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%'"), 0);
  for (const said of ['keel is left', 'Four of bronze', 'allergic to pollen', 'letter says'])
    assert.deepEqual(isKept(x, said), [], said);
  const last = await x.bring({ root });
  assert.deepEqual(new Set(last.report.items.map((i) => i.reason)), new Set(['forgotten']));
  assert.equal(await lineOf(x, last.id), undefined);
});

test('chats.purge: an import that is purged while it reads brings nothing more', async (t) => {
  let looks = Number.POSITIVE_INFINITY;
  const x = await importStart(t, {
    free: () => {
      if (looks-- === 0)
        x.d.store.tx((tx) => {
          const open = tx.prepare("SELECT id FROM imports WHERE state = 'reading'").all();
          purgeImports(
            tx,
            open.map((r) => String(r['id'])),
          );
        });
      return Number.MAX_SAFE_INTEGER;
    },
  });
  const { id } = await x.bring({ root: oldFolder(t) });
  // Before the second file, so that the first one is there and the second one is on its way.
  looks = 1;
  const by = await x.keepChats(id);
  await x.d.stop();
  assert.equal(looks, -1, 'it went on to the next file');
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%'"), 0);
  const isGone = "SELECT count(*) FROM imports WHERE id = ? AND state = 'failed' AND report = '{}'";
  assert.equal(x.count(isGone, by.id), 1, 'it is told of again');
});

test('chats.limits: a conversation that the index has let go of is found again once it was opened', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t, { [YARD]: String(FILES[YARD]) }) });
  await x.keepChats(id);
  x.d.store.tx((tx) => tx.prepare("DELETE FROM chunks WHERE path LIKE 'och:%'").run());
  const [hit] = (await sheet(x, { q: 'keel' })).earlier ?? [];
  assert.ok(hit !== undefined, 'the sheet does not look where the index has nothing');
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%'"), 0);
  await sheet(x, { chat: hit.ref });
  assert.ok(x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%'") > 0);
});

test('chats.limits: the first day is still found when only the second day is in the index', async (t) => {
  const x = await importStart(t);
  const messages = [
    { role: 'user', content: 'Check the windlass.', timestamp: '2026-02-01T09:00:00Z' },
    { role: 'assistant', content: 'The capstan is ready.', timestamp: '2026-02-02T09:00:00Z' },
    { role: 'user', content: 'Bring the rope.', timestamp: '2026-02-02T09:01:00Z' },
  ];
  const root = oldFolder(t, { 'sessions/boat.json': JSON.stringify(messages) });
  const { id } = await x.bring({ root });
  await x.keepChats(id);
  const days = (): number => x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%'");
  assert.equal(days(), 2);

  // One more document makes room for itself at the expense of just the older day.
  const { host, store } = x.d;
  const small = new DocumentIndex({
    ...{ clock: host.clock, store: () => store, redactor: () => host.port('redactor') },
    newId: idMaker(host.clock),
    most: x.count("SELECT count(*) FROM chunks WHERE kind = 'document'"),
  });
  const version = small.begin({ id: 'file_chart', space: 'work', labels: NO_LABELS, at: host.clock.now() });
  small.add(version, [{ locator: 'page1', title: '', text: 'Depths in the harbour.' }]);
  small.commit(version, { coverage: 'full' });
  assert.equal(days(), 1);
  assert.equal(x.count("SELECT count(*) FROM chunks WHERE path LIKE 'och:%.1#%'"), 1);

  const [hit] = (await sheet(x, { q: 'windlass' })).earlier ?? [];
  assert.ok(hit);
  assert.equal(hit.said[0]?.text, 'Check the windlass.');
  assert.equal((await sheet(x, { q: 'capstan' })).earlier?.[0]?.ref, hit.ref);
  assert.equal((await sheet(x, { q: 'windlass', space: 'personal' })).earlier, undefined);
  assert.equal(days(), 1, 'search alone rebuilt the index');
  await sheet(x, { chat: hit.ref });
  assert.equal(days(), 2);
  assert.equal(x.count("SELECT count(*) FROM recall_fts WHERE recall_fts MATCH 'windlass'"), 1);
  const rebuilt = x.d.rows("SELECT id FROM chunks WHERE path LIKE 'och:%' ORDER BY path");
  await sheet(x, { chat: hit.ref });
  assert.deepEqual(x.d.rows("SELECT id FROM chunks WHERE path LIKE 'och:%' ORDER BY path"), rebuilt);
});
