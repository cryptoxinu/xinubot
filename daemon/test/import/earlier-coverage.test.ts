import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { recoverReports } from '../../src/bots/import/chats/earlier-reports.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import { type ImportLab, bringAgain, ended, importStart, purge, talkOf } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

const removed = 'a file whose conversations were removed';
const hidden = 'sessions/2026-01-01 cove.jsonl';
const fresh = 'sessions/2026-03-01 buoy.jsonl';
const piers = (length: number, lines = 2) =>
  Object.fromEntries(
    Array.from({ length }, (_, n): [string, string] => [
      `sessions/2026-02-01 pier ${n}.jsonl`,
      talkOf(lines, `pier ${n}`),
    ]),
  );

function earlier(x: ImportLab, id: string): void {
  x.d.store.tx((tx) => {
    const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([id]);
    const report = JSON.parse(String(row?.['report'])) as ImportReport;
    delete report.card;
    for (const item of report.items) {
      delete item.of;
      delete item.talks;
    }
    tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?').run([
      JSON.stringify(report),
      id,
    ]);
  });
}

async function restart(t: TestContext, before: ImportLab): Promise<ImportLab> {
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  const again = x.d.store.tx((tx) => recoverReports(tx, x.d.host.port('blobs')));
  assert.equal(again, false);
  return x;
}

function chats(x: ImportLab, except = ''): string[] {
  return x.d
    .rows('SELECT chat FROM imported_chats WHERE position = 0 AND text <> ?', except)
    .map((row) => 'och:' + String(row['chat']));
}

test('chats.earlier: a hidden unchanged file outlives the last key of a keep', async (t) => {
  const before = await importStart(t);
  const previous = { ...piers(200), [hidden]: talkOf(2, 'the cove') };
  await bringAgain(before, { root: oldFolder(t, previous) });
  const missing = 'sessions/2025-12-01 quay.jsonl';
  const root = oldFolder(t, {
    ...previous,
    [fresh]: talkOf(2, 'the buoy'),
    [missing]: talkOf(2, 'the quay'),
  });
  const list = await before.bring({ root });
  rmSync(join(root, missing));
  const keep = await before.keepChats(list.id);
  assert.equal(keep.report.partial, true);
  assert.equal(keep.report.chats?.kept, 1);
  assert.equal(keep.report.items.find((i) => i.outcome === 'unchanged')?.files, 201);
  earlier(before, keep.id);
  const x = await restart(t, before);
  const visible = chats(x, 'Line 0 of the cove.');
  assert.equal(visible.length, 201);
  await purge(x, ...visible);
  const remaining = chats(x);
  assert.equal(remaining.length, 1);
  const group = async () => (await ended(x.d, keep.id)).report.items.find((i) => i.outcome === 'unchanged');
  const waiting = await group();
  assert.equal(waiting?.source, 'sessions/');
  assert.deepEqual(waiting.notes, [...Array<string>(200).fill(removed), 'and 1 more']);
  await purge(x, ...remaining);
  assert.equal((await group())?.source, removed);
});

test('chats.earlier: a visible arrival keeps its file name after the last key of a keep goes', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { ...piers(199), [fresh]: talkOf(2, 'the buoy') });
  const list = await before.bring({ root });
  for (const [path, text] of Object.entries(piers(199, 1))) writeFileSync(join(root, path), text);
  const arrival = '2026-04-01 skiff.jsonl';
  const later = { ['sessions/' + arrival]: talkOf(2, 'the skiff'), [hidden]: talkOf(2, 'the cove') };
  for (const [path, text] of Object.entries(later)) writeFileSync(join(root, path), text);
  const keep = await before.keepChats(list.id);
  assert.equal(keep.report.chats?.kept, 1);
  const changed = keep.report.items.find((i) => i.reason === 'changed');
  assert.equal(changed?.files, 201);
  assert.deepEqual(changed.notes.slice(199), [arrival, 'and 1 more']);
  earlier(before, keep.id);
  const x = await restart(t, before);
  const kept = chats(x);
  assert.equal(kept.length, 1);
  await bringAgain(x, { root: oldFolder(t, later) });
  await purge(x, ...kept);
  assert.equal(chats(x).length, 2);
  const { items } = (await ended(x.d, keep.id)).report;
  assert.equal(items.find((i) => i.outcome === 'proposed')?.source, removed);
  assert.deepEqual(
    items.find((i) => i.reason === 'changed'),
    changed,
  );
});

test('chats.earlier: an empty file is absent from the summary of a failed attempt', async (t) => {
  const before = await importStart(t);
  const files = { ...piers(200), [hidden]: talkOf(2, 'the cove') };
  const root = oldFolder(t, { ...files, 'sessions/empty.jsonl': '' });
  const list = await before.bring({ root });
  assert.equal(list.report.files, 202);
  rmSync(root, { recursive: true });
  const failed = await before.keepChats(list.id);
  assert.ok(failed.report.error);
  assert.equal(failed.report.items[0]?.files, 201);
  earlier(before, failed.id);
  // A previous recovery shared the valid hidden mark but also left an empty slot for the empty file.
  const linked = await before.keepChats(list.id);
  before.d.store.tx((tx) => {
    tx.prepare(
      `UPDATE imports SET known_by = NULL, report = json_set(report, '$.earlierKeys', json('[]'),
         '$.items[0].talks', report -> '$.items[0].of[200]', '$.items[0].of[200]', json('[]'))
       WHERE id = ?`,
    ).run([linked.id]);
  });
  const x = await restart(t, before);
  const again = await x.bring({ root: oldFolder(t, files) });
  const kept = await x.keepChats(again.id);
  assert.equal(kept.report.chats?.kept, 201);
  await purge(x, kept.id);
  for (const { id } of [failed, linked]) {
    const group = (await ended(x.d, id)).report.items[0];
    assert.equal(group?.notes[200], 'and 1 more');
    assert.equal(group?.source, removed);
  }
});

test('chats.earlier: a hidden unchanged replacement survives an equal file count', async (t) => {
  const before = await importStart(t);
  const original = { ...piers(200), [hidden]: talkOf(2, 'the cove') };
  const replacement = 'sessions/2025-11-01 inlet.jsonl';
  const inlet = talkOf(2, 'the inlet');
  await bringAgain(before, { root: oldFolder(t, { ...original, [replacement]: inlet }) });
  const missing = 'sessions/2025-12-01 quay.jsonl';
  const root = oldFolder(t, { ...original, [missing]: talkOf(2, 'the quay') });
  const list = await before.bring({ root });
  const other = await before.bring({ root });
  rmSync(join(root, missing));
  rmSync(join(root, hidden));
  writeFileSync(join(root, replacement), inlet);
  const keep = await before.keepChats(list.id);
  assert.equal(keep.report.partial, true);
  const group = keep.report.items.find((i) => i.outcome === 'unchanged');
  assert.equal(group?.files, 201);
  assert.equal(group.notes[200], 'and 1 more');
  assert.ok(group.notes.slice(0, 200).every((name) => name.includes('pier')));
  earlier(before, keep.id);
  // An earlier recovery may already have filled the last slot from the original count.
  const linked = await before.keepChats(other.id);
  before.d.store.tx((tx) => {
    const stored = tx.prepare('SELECT report FROM imports WHERE id = ?');
    const read = (id: string) => JSON.parse(String(stored.get([id])?.['report'])) as ImportReport;
    const report = read(linked.id);
    const target = report.items.find((i) => i.outcome === 'unchanged');
    const prior = read(other.id).items.find((i) => i.outcome === 'unchanged');
    assert.ok(target?.of && prior?.of?.[200]);
    target.of[200] = prior.of[200];
    report.earlierKeys = [];
    tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?').run([
      JSON.stringify(report),
      linked.id,
    ]);
  });
  const x = await restart(t, before);
  const counted = chats(x, 'Line 0 of the inlet.');
  assert.equal(counted.length, 201);
  await purge(x, ...counted);
  assert.equal(chats(x).length, 1);
  for (const { id } of [keep, linked]) {
    const after = (await ended(x.d, id)).report.items.find((i) => i.outcome === 'unchanged');
    assert.equal(after?.source, 'sessions/');
    assert.deepEqual(after.notes, [...Array<string>(200).fill(removed), 'and 1 more']);
  }
});

test('chats.earlier: unread siblings share hidden marks across restarts and successive purges', async (t) => {
  const before = await importStart(t);
  const old = piers(201);
  await bringAgain(before, { root: oldFolder(t, old) });
  const later = Object.fromEntries(
    Object.keys(old).map((path, n) => [path.replace('pier', 'boat'), talkOf(2, `boat ${n}`)]),
  );
  const root = oldFolder(t, { ...old, ...later, 'sessions/empty.jsonl': '' });
  const list = await before.bring({ root });
  assert.equal(list.report.files, 403);
  rmSync(root, { recursive: true });
  const failed = await before.keepChats(list.id);
  assert.ok(failed.report.error);
  assert.deepEqual(
    failed.report.items.map((i) => i.files),
    [201, 201],
  );
  const linked = await before.keepChats(list.id);
  // The first recovery stored both hidden marks once, but added an empty slot to each group.
  before.d.store.tx((tx) => {
    const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([failed.id]);
    const report = JSON.parse(String(row?.['report'])) as ImportReport;
    report.earlierKeys = [];
    const [first] = report.items;
    assert.ok(first);
    first.talks = report.items.flatMap((i) => i.of?.[200] ?? []);
    assert.equal(first.talks.length, 2);
    for (const item of report.items) {
      assert.ok(item.of);
      item.of[200] = [];
    }
    const put = tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?');
    put.run([JSON.stringify(report), failed.id]);
    // A later version already removed the slot on the sibling that holds the marks.
    first.of?.pop();
    put.run([JSON.stringify({ ...report, importId: linked.id }), linked.id]);
  });
  const x = await restart(t, before);
  const original = chats(x);
  assert.equal(original.length, 201);
  await bringAgain(x, { root: oldFolder(t, later) });
  await purge(x, ...original);
  const waiting = (await ended(x.d, failed.id)).report.items;
  assert.deepEqual(
    waiting.map((i) => i.source),
    ['sessions/', 'sessions/'],
  );
  assert.deepEqual(waiting.find((i) => i.outcome === 'unchanged')?.notes, [
    ...Array<string>(200).fill(removed),
    'and 1 more',
  ]);
  const y = await restart(t, x);
  const remaining = chats(y);
  assert.equal(remaining.length, 201);
  await purge(y, ...remaining);
  for (const { id } of [failed, linked]) {
    const done = (await ended(y.d, id)).report.items;
    assert.deepEqual(
      done.map((i) => i.source),
      [removed, removed],
    );
    for (const item of done) {
      assert.deepEqual(item.notes, [...Array<string>(200).fill(removed), 'and 1 more']);
    }
  }
});
