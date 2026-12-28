import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type ImportLab,
  bringAgain,
  conflict,
  hasArchive,
  importStart,
  isKept,
  linesOf,
  purge,
  talkOf,
} from '../support/import-lab.ts';
import { oldFolder, oldZip } from '../support/old-assistant.ts';

const first = 'sessions/first.jsonl';
const moved = 'sessions/Zorvelin.jsonl';

/** Leave the digest and the messages that the writer before 0176 kept. */
function earlierChat(x: ImportLab): string {
  const rows = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.equal(rows.length, 1);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  return 'och:' + String(rows[0]?.['chat']);
}

test('chats.earlier: a renamed shorter copy ending between steps stays removed', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(6) }) });
  await purge(x, earlierChat(x));
  const sibling = talkOf(5).replace('Line 4', 'A different turn');
  await bringAgain(x, { root: oldFolder(t, { [moved]: talkOf(5), 'sessions/other.jsonl': sibling }) });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'A different turn of the log.'"), 1);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 5);
});

test('chats.earlier: a waiting archive and its report follow a legacy prefix purged after counting', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(5) }) });
  const chat = earlierChat(x);
  const archive = await x.upload(
    oldZip({ [moved]: talkOf(6), 'sessions/yard.jsonl': talkOf(2, 'the yard') }),
  );
  const { id } = await x.bring({ archive });
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  assert.ok(isKept(x, 'Zorvelin').length > 0);
  await purge(x, chat);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal((await x.list(id)).conversations?.pickAgain, true);
  await assert.rejects(x.keepChats(id), conflict('folder_gone'));
  const report = JSON.stringify(await x.d.phone.call('GET', '/imports/' + id));
  assert.match(report, /yard.jsonl/);
  assert.doesNotMatch(report, /Zorvelin/);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.earlier: a third branch before two removed answers keeps only the new answer', async (t) => {
  const x = await importStart(t);
  const path = 'sessions/main.json';
  const file = (...answers: string[]) =>
    JSON.stringify({
      conversations: answers.map((answer) => ({
        id: 'main',
        messages: [
          { role: 'user', content: 'When is the tide?', timestamp: '2026-05-02T07:00:00Z' },
          { role: 'assistant', content: answer },
        ],
      })),
    });
  const root = oldFolder(t, { [path]: file('Noon.', 'Dusk.') });
  await bringAgain(x, { root });
  const refs = x.d.rows('SELECT DISTINCT chat FROM imported_chats').map((r) => 'och:' + String(r['chat']));
  assert.equal(refs.length, 2);
  for (const ref of refs) await purge(x, ref);
  writeFileSync(join(root, path), file('Dawn.', 'Noon.', 'Dusk.'));
  await bringAgain(x, { root });
  assert.deepEqual(
    x.d.rows('SELECT text FROM imported_chats ORDER BY position').map((r) => r['text']),
    ['When is the tide?', 'Dawn.'],
  );
});

/** Earlier reports have no card id or file membership. */
function earlierReports(x: ImportLab): void {
  x.d.store.tx((tx) => {
    tx.prepare(
      "UPDATE imports SET known_by = NULL, report = json_remove(report, '$.card', '$.items[0].talks', '$.items[1].talks')",
    ).run([]);
  });
}

test('chats.earlier: a legacy list keeps its file names until the last of two taps is removed', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const root = oldFolder(t, { [moved]: talkOf(3), [first]: talkOf(3, 'the yard') });
  const { id } = await x.bring({ root });
  writeFileSync(join(root, first), talkOf(2, 'the yard'));
  const partial = await x.keepChats(id);
  assert.equal(partial.report.partial, true);
  writeFileSync(join(root, first), talkOf(3, 'the yard'));
  const retry = await x.keepChats(id);
  assert.equal(retry.report.partial, false);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE source_blob IS NOT NULL'), 0);
  earlierReports(x);
  await purge(x, retry.id);
  assert.deepEqual([linesOf(x), linesOf(x, 'the yard')], [3, 0]);
  const report = async () => (await x.d.phone.call('GET', '/imports/' + id))['report'];
  const remaining = await report();
  assert.match(JSON.stringify(remaining), /Zorvelin/);
  assert.ok(remaining && typeof remaining === 'object' && !Array.isArray(remaining));
  assert.notEqual(remaining['chatsGone'], true);
  await assert.rejects(x.keepChats(id), conflict('conversations_removed'));
  await purge(x, partial.id);
  assert.doesNotMatch(JSON.stringify(await report()), /Zorvelin/);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('import.earlier: a note-only report loses its old Markdown attachment after restart and purge', async (t) => {
  const before = await importStart(t);
  await before.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const { id } = await before.bring({ root: oldFolder(t, { 'notes/Zorvelin.md': 'Berth four.' }) });
  const [file] = before.d.rows("SELECT id, body ->> '$.blob' AS blob FROM cards WHERE kind = 'file'");
  assert.ok(file);
  earlierReports(before);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  await purge(x, id);
  assert.equal(
    x.count(
      "SELECT count(*) FROM cards WHERE id = ? AND body ->> '$.purged' IS NOT NULL",
      String(file['id']),
    ),
    1,
  );
  assert.equal(x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', String(file['blob'])), 0);
});
