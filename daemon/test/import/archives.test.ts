import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import {
  type ImportLab,
  breaksAt,
  bringAgain,
  conflict,
  hasArchive,
  importStart,
  purge,
} from '../support/import-lab.ts';
import { oldFolder, oldZip } from '../support/old-assistant.ts';

const path = 'sessions/2026-05-10.json';
const other = 'sessions/2026-05-01.json';

function conversation(id: string, answer: string, more: string[] = []) {
  return {
    id,
    messages: [
      { role: 'user', content: 'When is the tide?', timestamp: '2026-05-02T07:00:00Z' },
      ...[answer, ...more].map((content, i) => ({ role: i % 2 === 0 ? 'assistant' : 'user', content })),
    ],
  };
}

const file = (...conversations: ReturnType<typeof conversation>[]): string =>
  JSON.stringify({ conversations });
const safe = conversation('other', 'Tomorrow.');

function answer(x: ImportLab, n: number): string {
  const rows = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', `Answer ${n}.`);
  assert.equal(rows.length, 1);
  return 'och:' + String(rows[0]?.['chat']);
}

for (const keep of [true, false]) {
  test(`chats.archives: an unchecked file ${keep ? 'after' : 'before'} confirmation`, async (t) => {
    const x = await importStart(t);
    const answers = Array.from({ length: 9 }, (_, i) => conversation('main', `Answer ${i}.`));
    await bringAgain(x, { root: oldFolder(t, { [path]: file(...answers) }) });
    await purge(x, answer(x, 8));
    const { chatCount } = LIMITS;
    t.after(() => void Object.assign(LIMITS, { chatCount }));
    // Both files fit, but the nine keys for one opening exceed the eight-row lookup limit.
    Object.assign(LIMITS, { chatCount: 2 });
    const archive = await x.upload(oldZip({ [path]: file(answers[0]!), [other]: file(safe) }));
    const { id, report } = await x.bring({ archive });
    const item = report.items.find((i) => i.source === path);
    assert.equal(item?.reason, 'over_limit');
    assert.match(item.notes.join(' '), /earlier deletions/);
    assert.equal((await x.list(id)).conversations?.count, 1);
    assert.deepEqual(hasArchive(x, archive), [1, true]);
    if (keep) {
      breaksAt(t, x, 0);
      const cut = await x.keepChats(id);
      assert.equal(cut.report.partial, true);
      assert.equal((await x.list(id)).conversations?.pickAgain, undefined);
      assert.deepEqual(hasArchive(x, archive), [1, true]);
      const tap = await x.keepChats(id);
      assert.equal(tap.report.chats?.needsFolder, true);
      assert.equal(tap.report.chats.leftOut, 1);
    }
    const beforePurge = hasArchive(x, archive);
    await purge(x, answer(x, 0));
    const atPurge = hasArchive(x, archive);
    await x.d.stop();

    const y = await importStart(t, { root: x.d.root });
    assert.deepEqual(atPurge, [0, false]);
    assert.deepEqual(hasArchive(y, archive), [0, false]);
    if (keep) assert.deepEqual(beforePurge, [0, false]);
    assert.equal(y.count('SELECT count(*) FROM imports WHERE archive = ?', archive), 0);
    assert.equal(y.count("SELECT count(*) FROM imported_chats WHERE text = 'Answer 0.'"), 0);
    assert.equal(y.count("SELECT count(*) FROM imported_chats WHERE text = 'Tomorrow.'"), keep ? 1 : 0);
    const line = (await y.list(id)).conversations;
    assert.deepEqual([line?.state, line?.pickAgain], [keep ? 'failed' : 'open', true]);
    await assert.rejects(y.keepChats(id), conflict('folder_gone'));
  });
}

test('chats.archives: only the affected space loses an incomplete count', async (t) => {
  const x = await importStart(t);
  const original = conversation('main', 'Answer 0.');
  await bringAgain(x, { root: oldFolder(t, { [path]: file(original) }) });
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  const work = await x.upload(oldZip({ [path]: file(safe), [other]: file(original) }));
  const personal = await x.upload(oldZip({ [path]: file(safe, original) }));
  const complete = await x.upload(oldZip({ [path]: file(safe) }));
  const preview = await x.upload(oldZip({ [other]: file(safe) }));
  const waiting = await x.bring({ archive: work });
  const separate = await x.bring({ archive: personal, space: 'personal' });
  const known = await x.bring({ archive: complete });
  await x.bring({ archive: preview, space: 'personal', dryRun: true });
  assert.equal(waiting.report.items.find((i) => i.source === other)?.reason, 'over_limit');
  assert.equal(separate.report.chats?.leftOut, 1);
  const [row] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'Answer 0.'");
  assert.ok(row);
  await purge(x, String(row['id']));
  assert.deepEqual(hasArchive(x, work), [0, false]);
  assert.equal((await x.list(waiting.id)).conversations?.pickAgain, true);
  for (const digest of [personal, complete, preview]) assert.deepEqual(hasArchive(x, digest), [1, true]);
  for (const { id } of [separate, known]) {
    assert.equal((await x.list(id)).conversations?.pickAgain, undefined);
    assert.equal((await x.keepChats(id)).report.chats?.kept, 1);
  }
});

test('chats.archives: assigned keys do not cover an omitted branch in the same file', async (t) => {
  const x = await importStart(t);
  const answers = Array.from({ length: 24 }, (_, i) =>
    conversation('main', `Answer ${i}.`, Array<string>(24).fill('More.')),
  );
  await bringAgain(x, { root: oldFolder(t, { [path]: file(...answers) }) });
  await purge(x, answer(x, 23));
  const pending = conversation('main', 'Later.', Array<string>(22).fill('Still later.'));
  const archive = await x.upload(oldZip({ [path]: file(safe, pending) }));
  const { id, report } = await x.bring({ archive });
  assert.equal(report.chats?.leftOut, 1);
  assert.match(report.items[0]!.notes.join(' '), /earlier deletions/);
  assert.equal((await x.list(id)).conversations?.count, 1);
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal((await x.list(id)).conversations?.pickAgain, true);
});
