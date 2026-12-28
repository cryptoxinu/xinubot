import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bringAgain, importStart, isKept, purge, talkOf } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

const path = 'sessions/first.jsonl';
const other = 'sessions/second.jsonl';

test('chats.history: extending a surviving copy cannot restore the removed continuation', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: talkOf(2), [other]: talkOf(4) });
  await bringAgain(x, { root });
  const [long] = x.d.rows('SELECT chat FROM imported_chats WHERE position = 3');
  assert.ok(long);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 6);
  await purge(x, 'och:' + String(long['chat']));
  writeFileSync(join(root, path), talkOf(5));
  await bringAgain(x, { root });
  assert.deepEqual(
    x.d.rows('SELECT text FROM imported_chats ORDER BY position').map((r) => r['text']),
    ['Line 0 of the log.', 'Line 1 of the log.'],
  );
});

test('chats.history: a legacy digest matches exactly five messages of six after the opening is gone', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: talkOf(5) }) });
  const [row] = x.d.rows('SELECT id, chat FROM imported_chats WHERE position = 0');
  assert.ok(row);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await purge(x, String(row['id']));
  await purge(x, 'och:' + String(row['chat']));
  const branch = talkOf(6).replace('Line 4', 'Another turn');
  await bringAgain(x, { root: oldFolder(t, { [other]: talkOf(6), 'sessions/branch.jsonl': branch }) });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Another turn of the log.'"), 1);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 6);
});

const session = (id: string, answer: string, longer = false) => ({
  id,
  messages: [
    { role: 'user', content: 'When is the tide?' },
    { role: 'assistant', content: answer },
    ...(longer ? [{ role: 'user', content: 'Thanks.' }] : []),
  ],
});

test('import.history: a reused folder with different untimed sessions keeps both proposals', async (t) => {
  const x = await importStart(t);
  const note = 'notes/boat.md';
  const file = 'sessions/main.json';
  const root = oldFolder(t, { [note]: 'Berth four.', [file]: JSON.stringify(session('yard', 'At noon.')) });
  const first = await x.bring({ root });
  writeFileSync(join(root, note), 'Berth nine.');
  writeFileSync(join(root, file), JSON.stringify(session('cove', 'At dusk.')));
  const second = await x.bring({ root });
  assert.equal((await x.list(first.id)).known.length, 1);
  const [line] = (await x.list(second.id)).known;
  assert.ok(line);
  assert.equal(line.ticked, false);
  assert.match(line.notes.join(), /waits.*Berth four/);
});

test('chats.history: reports and file cards made before 0176 lose a removed file name', async (t) => {
  const before = await importStart(t);
  await before.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const root = oldFolder(t, { 'sessions/Zorvelin.jsonl': talkOf(3) });
  const list = await before.bring({ root });
  const kept = await before.keepChats(list.id);
  const [row] = before.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  const otherRoot = oldFolder(t, { 'sessions/Marinel.jsonl': talkOf(3, 'the yard') });
  const otherList = await before.bring({ root: otherRoot });
  // The old writer rendered the same Markdown but saved neither file membership nor the file card id.
  before.d.store.tx((tx) => {
    tx.prepare('UPDATE import_items SET said_begins = NULL').run([]);
    tx.prepare(
      "UPDATE imports SET known_by = NULL, report = json_remove(report, '$.card', '$.items[0].talks', '$.items[0].of')",
    ).run([]);
  });
  assert.ok(isKept(before, 'Zorvelin').length > 0);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  assert.equal(x.count("SELECT count(*) FROM imports WHERE report ->> '$.card' IS NOT NULL"), 2);
  assert.doesNotMatch(JSON.stringify(await x.d.phone.call('GET', '/imports/' + list.id)), /earlierKeys/);
  await purge(x, 'och:' + String(row['chat']));
  for (const { id } of [list, kept])
    assert.doesNotMatch(JSON.stringify(await x.d.phone.call('GET', '/imports/' + id)), /Zorvelin/);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.match(JSON.stringify(await x.d.phone.call('GET', '/imports/' + otherList.id)), /Marinel/);
  const [file] = x.d.rows("SELECT report ->> '$.card' AS card FROM imports WHERE id = ?", list.id);
  const card = String(file?.['card']);
  const files = () =>
    x.count("SELECT count(*) FROM cards WHERE kind = 'file' AND body ->> '$.blob' IS NOT NULL");
  assert.equal(files(), 2);
  await purge(x, list.id);
  const purged = "SELECT count(*) FROM cards WHERE id = ? AND body ->> '$.purged' IS NOT NULL";
  assert.equal(x.count(purged, card), 1);
  assert.equal(files(), 1);
});

test('chats.history: a mixed file loses just the renamed alias in its count and report notes', async (t) => {
  const x = await importStart(t);
  const first = session('Zorvelin', 'At noon.');
  await bringAgain(x, { root: oldFolder(t, { 'sessions/start.json': JSON.stringify(first) }) });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  const file = 'sessions/combined.json';
  const mixed = (more: boolean) =>
    JSON.stringify({
      conversations: [session(first.id, 'At noon.', more), session('Marinel', 'At dusk.', more)],
    });
  const root = oldFolder(t, { [file]: mixed(false) });
  const list = await x.bring({ root });
  const waiting = await x.bring({ root });
  writeFileSync(join(root, file), mixed(true));
  const kept = await x.keepChats(list.id);
  assert.match(kept.report.items[0]?.notes.join() ?? '', /Zorvelin/);
  const counted = () => {
    const [input] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', waiting.id);
    const bytes = x.d.host.port('blobs').readNow(String(input?.['source_blob']));
    assert.ok(bytes);
    return Buffer.from(bytes).toString();
  };
  assert.match(counted(), /Zorvelin/);
  await purge(x, 'och:' + String(row['chat']));
  const report = await x.d.phone.call('GET', '/imports/' + kept.id);
  for (const text of [counted(), JSON.stringify(report)]) {
    assert.match(text, /combined.json/);
    assert.match(text, /Marinel/);
    assert.doesNotMatch(text, /Zorvelin/);
  }
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'At dusk.'"), 1);
});
