import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importStart, isKept, purge } from '../support/import-lab.ts';
import { oldFolder, oldZip } from '../support/old-assistant.ts';

const morning = 'Good morning.';
const messages = (answer: string, at?: string) => [
  { role: 'user', content: morning, timestamp: at },
  { role: 'assistant', content: answer, timestamp: at },
];
const conversation = (answer: string, at?: string): string =>
  JSON.stringify({ id: 'main', messages: messages(answer, at) });
const start = '2026-05-02T07:00:00Z';

for (const [what, files] of [
  [
    'a day in place of a time',
    {
      'sessions/2026-05-01.json': conversation('The tide is high.'),
      'sessions/2026-05-02.json': conversation('The tide is high.'),
      'sessions/2026-05-03.json': conversation('The tide is low.'),
    },
  ],
  [
    'two branches with a time',
    {
      'sessions/first.json': conversation('The tide is high.', start),
      'sessions/second.json': conversation('The tide is low.', start),
    },
  ],
  [
    'neither day nor time',
    {
      'sessions/first.jsonl': JSON.stringify({ sessionId: 'main', role: 'user', content: morning }),
      'sessions/second.jsonl': messages('The tide is low.')
        .map((m) => JSON.stringify({ sessionId: 'main', ...m }))
        .join('\n'),
    },
  ],
] as const)
  test('chats.same: a reused id with ' + what, async (t) => {
    const x = await importStart(t);
    const root = oldFolder(t, files);
    const count = Object.keys(files).length;
    const { id } = await x.bring({ root });
    assert.equal((await x.list(id)).conversations?.count, count);
    const { report } = await x.keepChats(id);
    assert.equal(report.partial, false);
    assert.equal(x.count('SELECT count(DISTINCT chat) FROM imported_chats WHERE text = ?', morning), count);
    assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'The tide is low.'"), 1);
    const again = await x.bring({ root });
    assert.equal((await x.list(again.id)).conversations, undefined);
    assert.equal(again.report.bySkip.changed, undefined);
  });

const transcript = '**User:** Which way?\n\n**Assistant:** By the shed.\n';
test('chats.same: a purged transcript stays away in another folder and in a longer archive', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { 'spring/sessions/2026-05-02.md': transcript });
  await x.keepChats((await x.bring({ root })).id);
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  const other = 'summer/sessions/2026-05-02.md';
  const next = await x.bring({ root: oldFolder(t, { [other]: transcript }) });
  assert.equal((await x.list(next.id)).conversations, undefined);
  assert.equal(next.report.bySkip.forgotten, 1);
  const archive = await x.upload(
    oldZip({
      [other]: transcript + '\n**User:** Thanks.\n',
      'summer/sessions/2026-05-02 other.md': transcript.replace('shed', 'bridge'),
    }),
  );
  const zipped = await x.bring({ archive });
  assert.equal((await x.list(zipped.id)).conversations?.count, 1);
  await x.keepChats(zipped.id);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text LIKE '%shed%'"), 0);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text LIKE '%bridge%'"), 1);
});

test('chats.names: the file name leaves both reports and the card when its last conversation goes', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const name = 'Zorvelin';
  const root = oldFolder(t, { ['sessions/2026-05-02 ' + name + '.md']: transcript });
  const first = await x.bring({ root });
  const kept = await x.keepChats(first.id);
  const cards = () =>
    x.count("SELECT count(*) FROM cards WHERE kind = 'file' AND body ->> '$.blob' IS NOT NULL");
  assert.ok(cards() > 0);
  assert.ok(isKept(x, name).length > 0);
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  for (const { id } of [first, kept]) {
    const report = await x.d.phone.call('GET', '/imports/' + id);
    assert.doesNotMatch(JSON.stringify(report), /Zorvelin/);
  }
  assert.deepEqual(isKept(x, name), []);
  assert.ok(cards() > 0);
  await purge(x, first.id, kept.id);
  assert.equal(cards(), 0);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body ->> '$.code' = 'import_list'"), 0);
});

const source = 'notes/boat.md';
test('import.same_source: two small archives of uncertain origin show both notes for a choice', async (t) => {
  const x = await importStart(t);
  const bring = async (note: string) => {
    const archive = await x.upload(oldZip({ [source]: note }));
    const { id } = await x.bring({ archive });
    const [line] = (await x.list(id)).known;
    assert.ok(line);
    return { line, keep: () => x.keep(id, [line.proposalId]) };
  };
  const first = await bring('Berth four.');
  const next = await bring('Berth nine.');
  assert.equal(next.line.ticked, false);
  assert.match(next.line.notes.join(), /waits.*Berth four/);
  await first.keep();
  const last = await bring('Berth seven.');
  assert.equal(last.line.ticked, false);
  assert.match(last.line.notes.join(), /Berth (four|nine)/);
  await last.keep();
  assert.equal(x.count("SELECT count(DISTINCT target) FROM proposals WHERE state = 'accepted'"), 2);
});

test('import.same_source: a later export replaces a waiting note and an older one cannot displace it', async (t) => {
  const x = await importStart(t);
  const bring = async (day: number) => {
    const messages = [
      { role: 'user', content: morning, timestamp: start },
      { role: 'assistant', content: 'Fine.', timestamp: '2026-05-0' + day + 'T09:00:00Z' },
    ];
    const archive = await x.upload(
      oldZip({
        [source]: 'Berth ' + day + '.',
        'sessions/main.json': JSON.stringify({ id: 'yard', messages }),
      }),
    );
    const { id, report } = await x.bring({ archive });
    const [line] = (await x.list(id)).known;
    assert.ok(line);
    return { id, line, path: report.items.find((i) => i.source === source)?.target };
  };
  const first = await bring(4);
  const later = await bring(7);
  assert.equal((await x.list(first.id)).known.length, 0);
  assert.equal(later.path, first.path);
  assert.match(later.line.notes.join(), /takes the place/);
  await x.keep(later.id, [later.line.proposalId]);
  const earlier = await bring(5);
  assert.notEqual(earlier.path, later.path);
  assert.equal(earlier.line.ticked, false);
  assert.match(earlier.line.notes.join(), /Berth 7/);
});

test('import.same_source: shared file names alone cannot withdraw another assistant’s notes', async (t) => {
  const x = await importStart(t);
  const bring = async (colour: string) => {
    const archive = await x.upload(
      oldZip({
        'notes/boat.md': 'The boat is ' + colour + '.',
        'notes/garden.md': 'The gate is ' + colour + '.',
        'notes/office.md': 'The door is ' + colour + '.',
      }),
    );
    return (await x.bring({ archive })).id;
  };
  const first = await bring('blue');
  const second = await bring('red');
  assert.equal((await x.list(first)).known.length, 3);
  const { known } = await x.list(second);
  assert.equal(known.length, 3);
  assert.ok(known.every((line) => !line.ticked && line.notes.join().includes('blue')));
});

test('chats.names: purging the import removes its report file and the card that opens its list', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const root = oldFolder(t, { 'sessions/2026-05-02 Zorvelin.md': transcript });
  const { id } = await x.bring({ root });
  const cards = () =>
    x.count(
      "SELECT count(*) FROM cards WHERE kind = 'file' AND body ->> '$.blob' IS NOT NULL OR body ->> '$.code' = 'import_list'",
    );
  assert.equal(cards(), 2);
  assert.ok(isKept(x, 'Zorvelin').length > 0);
  await purge(x, id);
  assert.equal(cards(), 0);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.names: the report of a large file loses its name with the last conversation', async (t) => {
  const x = await importStart(t);
  const conversations = Array.from({ length: 101 }, (_, id) => ({ id, messages: messages('Fine.', start) }));
  const root = oldFolder(t, { 'sessions/Zorvelin.json': JSON.stringify({ conversations }) });
  const { id } = await x.bring({ root });
  await x.keepChats(id);
  const refs = x.d.rows('SELECT DISTINCT chat FROM imported_chats').map((r) => 'och:' + String(r['chat']));
  assert.equal(refs.length, conversations.length);
  await purge(x, ...refs.slice(1));
  assert.ok(isKept(x, 'Zorvelin').length > 0);
  await purge(x, ...refs.slice(0, 1));
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.names: the list receives the file name without the internal purge marks', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { 'sessions/2026-05-02.md': transcript });
  const { report } = await x.bring({ root });
  assert.equal(report.items[0]?.source, 'sessions/2026-05-02.md');
  assert.equal(report.items[0]?.talks, undefined);
});
