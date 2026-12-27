import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { breaksAt, importStart, linesOf, talkOf } from '../support/import-lab.ts';
import { CHAT_FILES, oldFolder } from '../support/old-assistant.ts';

const EXPORT = 'conversations/export.json';
/** The file as it was. */
function restore(path: string): void {
  rmSync(path, { recursive: true, force: true });
  writeFileSync(path, String(CHAT_FILES[EXPORT]));
}
/** What becomes of the file between the list and the tap. */
const CHANGED: readonly [what: string, change: (path: string) => void, says: RegExp][] = [
  ['is not there any more', (path) => rmSync(path), /not there any more/],
  [
    'is a folder now',
    (path) => {
      rmSync(path);
      mkdirSync(path);
    },
    /not there any more/,
  ],
  ['is empty now', (path) => writeFileSync(path, ''), /empty/],
  ['is something else now', (path) => writeFileSync(path, '{"theme":"teal"}'), /unsupported_format/],
  [
    'holds fewer of them now',
    (path) => {
      const { conversations } = JSON.parse(String(CHAT_FILES[EXPORT])) as { conversations: unknown[] };
      writeFileSync(path, JSON.stringify({ conversations: conversations.slice(0, 1) }));
    },
    /there were 3 in it when they were counted/,
  ],
];
for (const [what, change, says] of CHANGED)
  test(`chats.counted: a file that was counted and ${what} is named, and nobody says that all of them are here`, async (t) => {
    const x = await importStart(t);
    const root = oldFolder(t, CHAT_FILES);
    const { id } = await x.bring({ root });
    assert.equal((await x.list(id)).conversations?.count, 5);
    change(join(root, EXPORT));
    const { state, report } = await x.keepChats(id);
    assert.deepEqual([state, report.partial], ['ready', true], 'it says that all of them are here');
    const item = report.items.find((i) => i.source === EXPORT);
    assert.match([item?.reason, ...(item?.notes ?? [])].join(' | '), says);
    assert.equal((await x.list(id)).conversations?.state, 'failed');
    // It is there again, and the same tap brings the rest.
    restore(join(root, EXPORT));
    assert.equal((await x.keepChats(id)).report.partial, false);
    assert.equal((await x.list(id)).conversations?.state, 'kept');
    assert.equal(x.count('SELECT count(DISTINCT chat) FROM imported_chats'), 5);
  });

test('chats.counted: of very many files each is named as far as there is room, the rest is counted, and one that came in part stands alone', async (t) => {
  const x = await importStart(t);
  const long = 'sessions/2026-06-01.jsonl';
  const names = Array.from({ length: 250 }, (_, n) => `2026-01-01 berth ${String(n).padStart(3, '0')}.jsonl`);
  const root = oldFolder(t, {
    ...Object.fromEntries(names.map((name, n) => [`sessions/${name}`, talkOf(2, `berth ${n}`)])),
    [long]: talkOf(500),
  });
  const { id, report: found } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 251);
  const [all, ...none] = found.items;
  assert.deepEqual([all?.source, all?.part, none.length], ['sessions/', '251 files', 0]);
  assert.equal(all?.notes.length, 201);
  assert.ok(all.notes.slice(0, 200).every((n) => long.endsWith(n) || names.includes(n)));
  assert.equal(all.notes.at(-1), 'and 51 more');
  assert.deepEqual([found.files, found.totals.proposed], [251, 251]);

  breaksAt(t, x, 400);
  const { report } = await x.keepChats(id);
  assert.equal(report.partial, true);
  assert.equal(linesOf(x), 400);
  assert.equal(report.items.length, 2);
  const alone = report.items.find((i) => i.source === long);
  assert.equal(alone?.reason, 'unreadable');
  assert.match(alone.notes.join(), /400 of its 500 messages are here/);
  const others = report.items.find((i) => i.source === 'sessions/');
  assert.equal(others?.part, '250 files');
  assert.equal(new Set(others.notes.filter((n) => names.includes(n))).size, 200);
  assert.equal(others.notes.at(-1), 'and 50 more');
  assert.deepEqual([report.files, report.totals.proposed, report.totals.skipped], [251, 250, 1]);
});
