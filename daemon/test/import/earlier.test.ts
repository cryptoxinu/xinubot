import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { countedIn } from '../../src/bots/import/chats/counted.ts';
import { handedIn, putInput } from '../../src/bots/import/handed.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import {
  type ImportLab,
  breaksAt,
  bringAgain,
  conflict,
  ended,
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

/** The waiting input itself held four fields per conversation before 0176. */
function earlierCount(x: ImportLab, id: string, oldKey?: (name: string) => string): void {
  const blobs = x.d.host.port('blobs');
  const [row] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', id);
  const blob = String(row?.['source_blob']);
  const handed = handedIn(blobs, blob);
  assert.ok(handed);
  const files = countedIn(handed.more ?? {});
  assert.ok(files);
  const counted = Object.fromEntries(
    [...files].map(([path, { chats, beyond }]) => [
      path,
      { chats: chats.map((c) => [oldKey?.(c.name) ?? c.key, c.count, c.digest, c.name]), beyond },
    ]),
  );
  x.d.store.tx((tx) => {
    const old = putInput(tx, blobs, { ...handed, more: { counted } });
    assert.notEqual(old, blob);
    tx.prepare('UPDATE imports SET source_blob = ? WHERE id = ?').run([old, id]);
    blobs.dropNow(tx, blob);
  });
}

test('chats.earlier: a renamed transcript in a four-field count leaves its archive and report', async (t) => {
  const x = await importStart(t);
  await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(5) }) });
  const chat = earlierChat(x);
  const yard = 'sessions/yard.jsonl';
  const sibling = talkOf(5).replace('Line 4', 'A different turn');
  const archive = await x.upload(oldZip({ [moved]: talkOf(5), [yard]: sibling }));
  const other = await x.upload(oldZip({ [yard]: sibling }));
  const { id } = await x.bring({ archive });
  const waiting = await x.bring({ archive: other });
  earlierCount(x, id);
  earlierCount(x, waiting.id);
  earlierReports(x);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await purge(x, chat);
  const { report } = await ended(x.d, id);
  const files = report.items.map((item) => item.source);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal(files.includes(moved), false);
  assert.ok(files.includes(yard));
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.equal((await x.list(id)).conversations?.pickAgain, true);
  await assert.rejects(x.keepChats(id), conflict('folder_gone'));
  assert.deepEqual(hasArchive(x, other), [1, true]);
  await x.keepChats(waiting.id);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 5);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'A different turn of the log.'"), 1);
});

test('chats.earlier: a four-field count matches a later import in its own space only', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip({ [moved]: talkOf(5) }));
  const other = await x.upload(oldZip({ 'sessions/other.jsonl': talkOf(5) }));
  const { id } = await x.bring({ archive });
  const personal = await x.bring({ archive: other, space: 'personal' });
  earlierCount(x, id);
  earlierCount(x, personal.id);
  earlierReports(x);
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(5) }) });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.deepEqual(hasArchive(x, other), [1, true]);
  await x.keepChats(personal.id);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal'"), 5);
});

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

test('chats.earlier: a four-field count distinguishes equal transcripts with different ids', async (t) => {
  const x = await importStart(t);
  const same = file('Noon.');
  const other = same.replace('"main"', '"harbour"');
  const renamed = 'sessions/Zorvelin.json';
  const archive = await x.upload(oldZip({ [renamed]: same }));
  const separate = await x.upload(oldZip({ 'sessions/quay.json': other }));
  const a = await x.bring({ archive });
  const b = await x.bring({ archive: separate });
  // Before 1405 even a timed id was counted under the file's path.
  const opening = JSON.stringify(['main', '2026-05-02T07:00:00Z', 'owner', 'When is the tide?']);
  const oldKey = x.d.store.readTx((r) => new Keys('', () => 0).of(r, renamed, opening, 'chat:work'));
  earlierCount(x, a.id, () => oldKey);
  earlierCount(x, b.id);
  earlierReports(x);
  await bringAgain(x, { root: oldFolder(t, { [path]: same }) });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.deepEqual(hasArchive(x, separate), [1, true]);
  assert.equal((await ended(x.d, b.id)).report.items[0]?.source, 'sessions/quay.json');
  assert.equal((await x.keepChats(b.id)).report.partial, false);
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 2);
});

test('chats.earlier: a failed keep without the folder loses its renamed file on purge', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [moved]: talkOf(5) });
  const { id } = await x.bring({ root });
  earlierCount(x, id);
  earlierReports(x);
  rmSync(root, { recursive: true });
  const failed = await x.keepChats(id);
  assert.equal(failed.report.partial, true);
  assert.equal(failed.report.items[0]?.source, moved);
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(5) }) });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  assert.notEqual((await ended(x.d, failed.id)).report.items[0]?.source, moved);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.earlier: a new answer gets a fresh key when the removed answer is absent', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file('Noon.', 'Dusk.') });
  await bringAgain(x, { root });
  const key = (text: string) => {
    const rows = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', text);
    assert.equal(rows.length, 1, text);
    return String(rows[0]?.['chat']);
  };
  const noon = key('Noon.');
  const dusk = key('Dusk.');
  await purge(x, 'och:' + noon);
  writeFileSync(join(root, path), file('Dusk.', 'Dawn.'));
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  breaksAt(t, x, 0);
  assert.equal((await x.keepChats(id)).report.partial, true);
  writeFileSync(join(root, path), file('Dawn.', 'Dusk.'));
  assert.equal((await x.keepChats(id)).report.partial, false);
  const dawn = key('Dawn.');
  assert.notEqual(dawn, noon);
  for (const answers of [['Dusk.', 'Dawn.'], ['Dawn.'], ['Dawn.', 'Noon.', 'Dusk.']]) {
    writeFileSync(join(root, path), file(...answers));
    const again = await x.bring({ root });
    assert.equal((await x.list(again.id)).conversations, undefined);
    assert.equal(again.report.items[0]?.outcome, 'unchanged');
    assert.deepEqual([key('Dusk.'), key('Dawn.')], [dusk, dawn]);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 4);
  }
});

test('chats.earlier: a third branch before two removed answers keeps only the new answer', async (t) => {
  const x = await importStart(t);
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

test('chats.earlier: a surviving answer keeps its key when a third branch comes first', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file('Noon.', 'Dusk.') });
  await bringAgain(x, { root });
  const keys = (answer: string) =>
    x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', answer).map((r) => String(r['chat']));
  const noon = keys('Noon.');
  const dusk = keys('Dusk.');
  assert.equal(noon.length, 1);
  assert.equal(dusk.length, 1);
  await purge(x, 'och:' + String(noon[0]));
  writeFileSync(join(root, path), file('Dawn.', 'Noon.', 'Dusk.'));
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  breaksAt(t, x, 0);
  assert.equal((await x.keepChats(id)).report.partial, true);
  assert.deepEqual(keys('Dusk.'), dusk);
  assert.equal((await x.keepChats(id)).report.partial, false);
  const history = () => {
    assert.deepEqual([keys('Dawn.').length, keys('Noon.'), keys('Dusk.')], [1, [], dusk]);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 4);
  };
  history();
  const again = await x.bring({ root });
  assert.equal((await x.list(again.id)).conversations, undefined);
  history();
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
  const { report: remaining } = await ended(x.d, id);
  assert.match(JSON.stringify(remaining), /Zorvelin/);
  assert.notEqual(remaining['chatsGone'], true);
  await assert.rejects(x.keepChats(id), conflict('conversations_removed'));
  await purge(x, partial.id);
  const { report: gone } = await ended(x.d, id);
  assert.equal(gone['chatsGone'], true);
  assert.doesNotMatch(JSON.stringify(gone), /Zorvelin/);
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

function keyOfAnswer(x: ImportLab, text: string): string {
  const rows = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', text);
  assert.equal(rows.length, 1, text);
  return String(rows[0]?.['chat']);
}

test('chats.earlier: an old purge with only the key still bars the same answer after upgrade', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file('Noon.', 'Dusk.') });
  await bringAgain(before, { root });
  const noon = keyOfAnswer(before, 'Noon.');
  const dusk = keyOfAnswer(before, 'Dusk.');
  await purge(before, 'och:' + noon);
  // The writer before 0176 cleared the transcript digest and left just the short key in the purge table.
  before.d.store.tx((tx) => {
    tx.prepare('UPDATE import_items SET said_begins = NULL').run([]);
    tx.prepare('DELETE FROM imported_chats_gone WHERE chat <> ?').run([noon.slice(0, 24)]);
  });
  earlierReports(before);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  assert.equal(x.count('SELECT count(*) FROM imported_chats_gone'), 1);
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE said_digest IS NOT NULL'), 1);
  for (const answers of [['Noon.', 'Dusk.'], ['Dusk.', 'Noon.'], ['Dusk.'], ['Noon.']]) {
    writeFileSync(join(root, path), file(...answers));
    await bringAgain(x, { root });
    assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
    assert.equal(keyOfAnswer(x, 'Dusk.'), dusk);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 2);
  }
});

test('chats.earlier: failed old taps with no rows use their list for each file after restart', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [moved]: talkOf(5), [first]: talkOf(3, 'the yard') });
  const list = await before.bring({ root });
  earlierCount(before, list.id);
  rmSync(root, { recursive: true });
  const attempts = [await before.keepChats(list.id), await before.keepChats(list.id)];
  for (const attempt of attempts) {
    assert.equal(attempt.report.partial, true);
    assert.equal(before.count('SELECT count(source_blob) FROM imports WHERE id = ?', attempt.id), 0);
  }
  assert.equal(before.count('SELECT count(source_blob) FROM imports WHERE id = ?', list.id), 1);
  assert.equal(before.count('SELECT count(*) FROM imported_chats'), 0);
  earlierReports(before);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  await bringAgain(x, { root: oldFolder(t, { [first]: talkOf(5) }) });
  await purge(x, 'och:' + keyOfAnswer(x, 'Line 4 of the log.'));
  for (const { id } of [list, ...attempts]) {
    const files = (await ended(x.d, id)).report.items.map((item) => item.source);
    assert.ok(files.includes(first));
    assert.ok(!files.includes(moved));
  }
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.earlier: a four-field count loses its path on the second changed-key purge', async (t) => {
  const x = await importStart(t);
  const source = 'sessions/Zorvelin.json';
  const both = file('Noon.', 'Dusk.').replace('"main"', '"Marinel"').replace('"main"', '"Pieron"');
  const list = await x.bring({ root: oldFolder(t, { [source]: both, [first]: talkOf(3) }) });
  earlierCount(x, list.id, (name) => {
    const opening = name
      ? [name, '2026-05-02T07:00:00Z', 'owner', 'When is the tide?']
      : [null, null, 'owner', 'Line 0 of the log.'];
    return x.d.store.readTx((r) =>
      new Keys('', () => 0).of(r, name ? source : first, JSON.stringify(opening), 'chat:work'),
    );
  });
  earlierReports(x);
  const input = () => {
    const [row] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', list.id);
    const handed = handedIn(x.d.host.port('blobs'), String(row?.['source_blob']));
    assert.ok(handed);
    return JSON.stringify(handed.more);
  };
  await bringAgain(x, { root: oldFolder(t, { [path]: both }) });
  await purge(x, 'och:' + keyOfAnswer(x, 'Noon.'));
  assert.doesNotMatch(input(), /Marinel/);
  assert.match(input(), /Pieron/);
  assert.match(input(), /Zorvelin/);
  await purge(x, 'och:' + keyOfAnswer(x, 'Dusk.'));
  assert.doesNotMatch(input(), /Zorvelin|Pieron|Marinel/);
  assert.match(input(), /first.jsonl/);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  await x.keepChats(list.id);
  assert.equal(linesOf(x), 3);
});

test('chats.earlier: a shorter surviving answer keeps the longer branch in either order', async (t) => {
  const x = await importStart(t);
  const longer = file('Noon.', 'Dusk.').replace('"Dusk."}', '"Dusk."},{"role":"user","content":"Thanks."}');
  const root = oldFolder(t, { [path]: longer });
  await bringAgain(x, { root });
  const dusk = keyOfAnswer(x, 'Dusk.');
  await purge(x, 'och:' + keyOfAnswer(x, 'Noon.'));
  for (const answers of [['Dusk.'], ['Noon.', 'Dusk.'], ['Dusk.', 'Noon.']]) {
    writeFileSync(join(root, path), file(...answers));
    const { id } = await x.bring({ root });
    assert.equal((await x.list(id)).conversations, undefined);
    assert.equal(keyOfAnswer(x, 'Dusk.'), dusk);
    assert.equal(keyOfAnswer(x, 'Thanks.'), dusk);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 3);
  }
});
