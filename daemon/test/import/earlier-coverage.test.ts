import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { asCounted, countedIn } from '../../src/bots/import/chats/counted.ts';
import { recoverReports } from '../../src/bots/import/chats/earlier-reports.ts';
import { forgetNames } from '../../src/bots/import/chats/names.ts';
import { handedIn, putInput } from '../../src/bots/import/handed.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import type { Row, Tx } from '../../src/store/index.ts';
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

async function replacementAtRestart(t: TestContext, extra?: number): Promise<void> {
  const before = await importStart(t);
  const original = { ...piers(200 + (extra ?? 0)), [hidden]: talkOf(2, 'the cove') };
  const replacement = 'sessions/2025-11-01 inlet.jsonl';
  const inlet = talkOf(2, 'the inlet');
  await bringAgain(before, { root: oldFolder(t, { ...original, [replacement]: inlet }) });
  if (extra === undefined) {
    await bringAgain(before, { root: oldFolder(t, { [fresh]: talkOf(2, 'the buoy') }) });
  }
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
  const more = 1 + (extra ?? 0);
  assert.equal(group?.files, 200 + more);
  assert.equal(group.notes[200], `and ${more} more`);
  assert.ok(group.notes.slice(0, 200).every((name) => name.includes('pier')));
  // An earlier recovery may already have filled the last slot from the original count.
  const linked = await before.keepChats(other.id);
  const [row] = before.d.rows('SELECT report FROM imports WHERE id = ?', other.id);
  const listReport = JSON.parse(String(row?.['report'])) as ImportReport;
  const prior = listReport.items.find((i) => i.outcome === 'unchanged');
  assert.equal(prior?.of?.length, 200 + more);
  if (extra !== undefined) {
    // The purge shortened the list before this version could inspect the old recovery.
    const [cove] = before.d.rows("SELECT chat FROM imported_chats WHERE text = 'Line 0 of the cove.'");
    assert.ok(cove);
    await purge(before, 'och:' + String(cove['chat']));
  }
  earlier(before, keep.id);
  before.d.store.tx((tx) => {
    const stored = tx.prepare('SELECT report FROM imports WHERE id = ?');
    const read = (id: string) => JSON.parse(String(stored.get([id])?.['report'])) as ImportReport;
    const report = read(linked.id);
    const target = report.items.find((i) => i.outcome === 'unchanged');
    assert.ok(target?.of && prior?.of);
    target.of = prior.of;
    report.earlierKeys = [];
    tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?').run([
      JSON.stringify(report),
      linked.id,
    ]);
  });
  if (extra === undefined) {
    // The first extra key already disproves coverage, even in a much larger space.
    let largest = 0;
    before.d.store.tx((tx) => {
      const measured = watching(tx, (rows) => {
        largest = Math.max(largest, rows.length);
      });
      assert.equal(recoverReports(measured, before.d.host.port('blobs')), true);
    });
    assert.ok(largest <= 202, `read ${largest} rows for 201 candidates`);
  }
  const x = await restart(t, before);
  const counted = chats(x, 'Line 0 of the inlet.');
  assert.equal(counted.length, extra === undefined ? 202 : 200 + extra);
  await purge(x, ...counted);
  assert.equal(chats(x).length, 1);
  for (const { id } of [linked, keep]) {
    const after = (await ended(x.d, id)).report.items.find((i) => i.outcome === 'unchanged');
    assert.equal(after?.source, 'sessions/');
    assert.deepEqual(after.notes, [...Array<string>(200).fill(removed), `and ${more} more`]);
  }
  const y = await restart(t, x);
  await purge(y, ...chats(y));
  for (const { id } of [linked, keep]) {
    const done = (await ended(y.d, id)).report.items.find((i) => i.outcome === 'unchanged');
    assert.equal(done?.source, removed);
  }
}

test('chats.earlier: a hidden unchanged replacement survives an equal file count', (t) =>
  replacementAtRestart(t));

for (const extra of [0, 1]) {
  test(`chats.earlier: a shortened list cannot confirm the guessed tail of ${201 + extra} files`, (t) =>
    replacementAtRestart(t, extra));
}

test('chats.earlier: a visible unchanged path can hold another stored conversation', async (t) => {
  const before = await importStart(t);
  const a = talkOf(2, 'the cove');
  const b = talkOf(2, 'the inlet');
  for (const text of [a, b]) await bringAgain(before, { root: oldFolder(t, { [hidden]: text }) });
  assert.equal(chats(before).length, 2);
  const root = oldFolder(t, { [hidden]: a, [fresh]: talkOf(2, 'the buoy') });
  const list = await before.bring({ root });
  const other = await before.bring({ root });
  rmSync(join(root, fresh));
  writeFileSync(join(root, hidden), b);
  const keep = await before.keepChats(list.id);
  const linked = await before.keepChats(other.id);
  assert.equal(keep.report.items.find((i) => i.outcome === 'unchanged')?.source, hidden);
  earlier(before, keep.id);
  before.d.store.tx((tx) => {
    const read = (id: string) => {
      const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([id]);
      return JSON.parse(String(row?.['report'])) as ImportReport;
    };
    const report = read(linked.id);
    const item = report.items.find((i) => i.source === hidden);
    const prior = read(other.id).items.find((i) => i.source === hidden);
    assert.ok(item && prior?.talks);
    item.talks = prior.talks;
    report.earlierKeys = [];
    tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?').run([
      JSON.stringify(report),
      linked.id,
    ]);
  });
  const x = await restart(t, before);
  await purge(x, ...chats(x, 'Line 0 of the inlet.'));
  assert.equal(chats(x).length, 1);
  for (const { id } of [keep, linked]) {
    const { items } = (await ended(x.d, id)).report;
    assert.equal(items.find((i) => i.outcome === 'unchanged')?.source, hidden);
  }
  assert.equal(
    (await ended(x.d, list.id)).report.items.some((i) => i.source === hidden),
    false,
  );
  const y = await restart(t, x);
  await purge(y, ...chats(y));
  for (const { id } of [keep, linked]) {
    const { items } = (await ended(y.d, id)).report;
    assert.equal(items.find((i) => i.outcome === 'unchanged')?.source, removed);
  }
});

async function changedAtRestart(t: TestContext, grouped: boolean): Promise<void> {
  const before = await importStart(t);
  const original = { ...(grouped ? piers(199) : {}), [fresh]: talkOf(2, 'the buoy') };
  const files = grouped ? { ...original, [hidden]: talkOf(2, 'the cove') } : original;
  await bringAgain(before, { root: oldFolder(t, files) });
  const counted = chats(before);
  assert.equal(counted.length, grouped ? 201 : 1);
  const missing = 'sessions/2025-12-01 quay.jsonl';
  const root = oldFolder(t, { ...files, [missing]: talkOf(2, 'the quay') });
  const list = await before.bring({ root });
  rmSync(join(root, missing));
  const replacements: Record<string, string> = { [fresh]: talkOf(2, 'the skiff') };
  if (grouped) replacements[hidden] = talkOf(2, 'the inlet');
  for (const path of Object.keys(files)) {
    writeFileSync(join(root, path), replacements[path] ?? talkOf(2, 'new ' + path));
  }
  const keep = await before.keepChats(list.id);
  const changed = keep.report.items.find((i) => i.reason === 'changed');
  assert.ok(changed);
  assert.equal(changed.files, grouped ? 201 : undefined);
  assert.equal(keep.report.chats?.kept, 0);
  earlier(before, keep.id);
  const x = await restart(t, before);
  await bringAgain(x, { root: oldFolder(t, replacements) });
  await purge(x, ...counted);
  assert.equal(chats(x).length, grouped ? 2 : 1);
  const read = async (lab: ImportLab) =>
    (await ended(lab.d, keep.id)).report.items.find((i) => i.reason === 'changed');
  const waiting = await read(x);
  assert.equal(waiting?.source, grouped ? 'sessions/' : fresh);
  if (grouped) {
    assert.deepEqual(waiting.notes, [
      '2026-03-01 buoy.jsonl',
      ...Array<string>(199).fill(removed),
      'and 1 more',
    ]);
    await purge(x, ...chats(x, 'Line 0 of the inlet.'));
    const last = await read(x);
    assert.equal(last?.source, 'sessions/');
    assert.deepEqual(last.notes, [...Array<string>(200).fill(removed), 'and 1 more']);
  }
  const y = await restart(t, x);
  await purge(y, ...chats(y));
  assert.equal((await read(y))?.source, removed);
}

test('chats.earlier: a changed replacement keeps its counted path until the last purge', (t) =>
  changedAtRestart(t, false));

test('chats.earlier: a changed replacement keeps its visible name and then its hidden group', (t) =>
  changedAtRestart(t, true));

async function unreadSiblings(t: TestContext, partial: 'none' | 'here' | 'elsewhere'): Promise<void> {
  const before = await importStart(t);
  const old = piers(201);
  await bringAgain(before, { root: oldFolder(t, old) });
  const later = Object.fromEntries(
    Object.keys(old).map((path, n) => [path.replace('pier', 'boat'), talkOf(2, `boat ${n}`)]),
  );
  const other = 'history/2026-02-01 shore.jsonl';
  const elsewhere = partial === 'elsewhere' ? { [other]: talkOf(2, 'the shore') } : {};
  const root = oldFolder(t, { ...old, ...later, ...elsewhere, 'sessions/empty.jsonl': '' });
  const list = await before.bring({ root });
  assert.equal(list.report.files, partial === 'elsewhere' ? 404 : 403);
  if (partial !== 'none') {
    // A file has more conversations than fitted in the count.
    const blobs = before.d.host.port('blobs');
    const [row] = before.d.rows('SELECT source_blob FROM imports WHERE id = ?', list.id);
    const blob = String(row?.['source_blob']);
    const handed = handedIn(blobs, blob);
    assert.ok(handed);
    const files = new Map(countedIn(handed.more ?? {}));
    const path = partial === 'here' ? 'sessions/2026-02-01 boat 0.jsonl' : other;
    const seen = files.get(path);
    assert.ok(seen);
    files.set(path, { ...seen, beyond: 1 });
    before.d.store.tx((tx) => {
      const input = putInput(tx, blobs, { ...handed, more: { ...handed.more, ...asCounted(files) } });
      tx.prepare('UPDATE imports SET source_blob = ? WHERE id = ?').run([input, list.id]);
      blobs.dropNow(tx, blob);
    });
  }
  rmSync(root, { recursive: true });
  const failed = await before.keepChats(list.id);
  assert.ok(failed.report.error);
  const siblings = (report: ImportReport) => report.items.filter((i) => i.files === 201);
  assert.equal(siblings(failed.report).length, 2);
  assert.equal(failed.report.chats?.leftOut, partial === 'none' ? 0 : 1);
  const linked = await before.keepChats(list.id);
  const upgraded = await before.keepChats(list.id);
  const originalReport = await before.keepChats(list.id);
  earlier(before, originalReport.id);
  // The first recovery shared the fully counted marks and added an empty slot to each group.
  const shared = before.d.store.tx((tx) => {
    const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([failed.id]);
    const report = JSON.parse(String(row?.['report'])) as ImportReport;
    report.earlierKeys = [];
    const groups = siblings(report);
    const [first] = groups;
    assert.ok(first);
    first.talks = groups.flatMap((i) => {
      const mark = i.of?.[200];
      return Array.isArray(mark) ? mark : [];
    });
    assert.equal(first.talks.length, partial === 'here' ? 1 : 2);
    for (const item of groups) {
      assert.ok(item.of);
      item.of[200] = [];
    }
    const put = tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?');
    put.run([JSON.stringify(report), failed.id]);
    // A later version already removed the slot on the sibling that holds the marks.
    first.of?.pop();
    put.run([JSON.stringify({ ...report, importId: linked.id }), linked.id]);
    // Another recovery already dropped the slot on both siblings.
    groups[1]?.of?.pop();
    put.run([JSON.stringify({ ...report, importId: upgraded.id }), upgraded.id]);
    return first.talks;
  });
  const x = await restart(t, before);
  const original = chats(x);
  assert.equal(original.length, 201);
  await bringAgain(x, { root: oldFolder(t, { ...later, ...elsewhere }) });
  await purge(x, ...original);
  const waiting = siblings((await ended(x.d, failed.id)).report);
  assert.deepEqual(
    waiting.map((i) => i.source),
    ['sessions/', 'sessions/'],
  );
  assert.deepEqual(waiting.find((i) => i.outcome === 'unchanged')?.notes, [
    ...Array<string>(200).fill(removed),
    'and 1 more',
  ]);
  // A shorter list could leave both slots unknown even when every conversation had room.
  x.d.store.tx((tx) => {
    const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([upgraded.id]);
    const report = JSON.parse(String(row?.['report'])) as ImportReport;
    const groups = siblings(report);
    const [first] = groups;
    assert.ok(first);
    first.talks = shared;
    for (const item of groups) {
      assert.ok(item.of);
      item.of[200] = 'many';
    }
    tx.prepare('UPDATE imports SET report = ? WHERE id = ?').run([JSON.stringify(report), upgraded.id]);
  });
  const y = await restart(t, x);
  const remaining = chats(y);
  assert.equal(remaining.length, partial === 'elsewhere' ? 202 : 201);
  await purge(y, ...remaining);
  for (const { id } of [failed, linked, upgraded, originalReport]) {
    const { report } = await ended(y.d, id);
    assert.equal('earlierKeys' in report, false);
    assert.ok(report.items.every((item) => !('talks' in item || 'of' in item)));
    if (partial === 'elsewhere') assert.ok(report.items.some((i) => i.source === other));
    const done = siblings(report);
    assert.deepEqual(
      done.map((i) => i.source),
      partial === 'here' ? ['sessions/', 'sessions/'] : [removed, removed],
    );
    for (const item of done) {
      assert.deepEqual(item.notes, [...Array<string>(200).fill(removed), 'and 1 more']);
    }
  }
}

test('chats.earlier: unread siblings share hidden marks across restarts and successive purges', (t) =>
  unreadSiblings(t, 'none'));

test('chats.earlier: a partial hidden file keeps unread siblings open across restarts', (t) =>
  unreadSiblings(t, 'here'));

test('chats.earlier: a partial file elsewhere leaves confirmed sibling coverage intact', (t) =>
  unreadSiblings(t, 'elsewhere'));

/** Observe what actually crosses the database boundary without substituting a query result. */
function watching(tx: Tx, observe: (rows: Row[]) => void): Tx {
  return {
    ...tx,
    prepare(sql) {
      const statement = tx.prepare(sql);
      if (!/\bimported_chats\b/.test(sql)) return statement;
      return {
        ...statement,
        all(params) {
          const rows = statement.all(params);
          observe(rows);
          return rows;
        },
        get(params) {
          const row = statement.get(params);
          if (row) observe([row]);
          return row;
        },
      };
    },
  };
}

test('chats.earlier: cleanup leaves oversized openings in storage and keeps uncertain names', async (t) => {
  const before = await importStart(t);
  const files = { [hidden]: talkOf(2, 'the cove') };
  await bringAgain(before, { root: oldFolder(t, files) });
  const root = oldFolder(t, { ...files, [fresh]: talkOf(2, 'the buoy') });
  const list = await before.bring({ root });
  rmSync(join(root, fresh));
  const keep = await before.keepChats(list.id);
  earlier(before, keep.id);
  const x = await restart(t, before);
  const original = chats(x);
  assert.equal(original.length, 1);
  await bringAgain(x, { root: oldFolder(t, { [fresh]: talkOf(2, 'the buoy') }) });
  x.d.store.tx((tx) => {
    tx.prepare("UPDATE imported_chats SET text = ? WHERE text = 'Line 0 of the buoy.'").run([
      '波'.repeat(Math.ceil(LIMITS.file / 3)),
    ]);
  });
  await purge(x, ...original);
  const path = async () => (await ended(x.d, keep.id)).report.items.find((i) => i.outcome === 'unchanged');
  assert.equal((await path())?.source, hidden);
  let bytes = 0;
  x.d.store.tx((tx) => {
    const measured = watching(tx, (rows) => {
      for (const row of rows) bytes += Buffer.byteLength(JSON.stringify(row));
    });
    forgetNames(measured, x.d.host.port('blobs'));
  });
  assert.ok(bytes < LIMITS.file, `read ${bytes} bytes of surviving rows`);
  const remaining = chats(x);
  assert.equal(remaining.length, 1);
  await bringAgain(x, { root: oldFolder(t, files), space: 'personal' });
  await purge(x, ...remaining);
  assert.equal(chats(x).length, 1);
  assert.equal((await path())?.source, removed);
});
