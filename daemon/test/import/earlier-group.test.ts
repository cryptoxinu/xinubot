import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { talkOf as markOf } from '../../src/bots/import/chats/begins.ts';
import { countedIn } from '../../src/bots/import/chats/counted.ts';
import { recoverReports } from '../../src/bots/import/chats/earlier-reports.ts';
import { handedIn, putInput } from '../../src/bots/import/handed.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import {
  type ImportLab,
  bringAgain,
  ended,
  importStart,
  isKept,
  purge,
  talkOf,
} from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

function stored(x: ImportLab, id: string): ImportReport {
  const [row] = x.d.rows('SELECT report FROM imports WHERE id = ?', id);
  return JSON.parse(String(row?.['report'])) as ImportReport;
}

function input(x: ImportLab, id: string) {
  const [row] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', id);
  const blob = String(row?.['source_blob']);
  const handed = handedIn(x.d.host.port('blobs'), blob);
  assert.ok(handed);
  const files = countedIn(handed.more ?? {});
  assert.ok(files);
  return { blob, handed, files };
}

async function twoPurges(t: TestContext, upgrade: boolean, shortened = false): Promise<void> {
  const before = await importStart(t);
  if (upgrade) await before.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const hidden = 'sessions/2026-01-01 Zorvelin.json';
  const timestamp = '2026-05-02T07:00:00Z';
  const question = 'When is the tide?';
  const both = JSON.stringify({
    conversations: ['Marinel', 'Pieron'].map((id, n) => ({
      id,
      messages: [
        { role: 'user', content: question, timestamp },
        { role: 'assistant', content: n === 0 ? 'Noon.' : 'Dusk.' },
      ],
    })),
  });
  const others = Array.from({ length: 200 }, (_, n) => `sessions/2026-02-01 berth ${n}.jsonl`);
  const earlier = { 'sessions/2025-12-01 quay.jsonl': talkOf(2, 'the quay') };
  const root = oldFolder(t, {
    ...Object.fromEntries(others.map((path, n) => [path, talkOf(2, `berth ${n}`)])),
    [hidden]: both,
    ...(shortened ? earlier : {}),
  });
  const { id, report } = await before.bring({ root });
  assert.equal(report.items[0]?.files, shortened ? 202 : 201);
  assert.equal(report.items[0]?.notes[200], shortened ? 'and 2 more' : 'and 1 more');
  assert.doesNotMatch(JSON.stringify(report), /Zorvelin/);
  if (shortened) {
    const quay = await before.bring({ root: oldFolder(t, earlier) });
    await purge(before, (await before.keepChats(quay.id)).id);
    assert.equal(input(before, id).files.size, 201);
  }

  // Before 0176 the count had four fields, and the report had no membership for the group.
  const blobs = before.d.host.port('blobs');
  const { blob, handed, files } = input(before, id);
  const legacy = stored(before, id);
  before.d.store.tx((tx) => {
    const keys = new Keys('', () => 0);
    const counted = Object.fromEntries(
      [...files].map(([path, { chats, beyond }]) => {
        const lines = chats.map(({ key, count, digest, name }) => {
          const opening = JSON.stringify([name, timestamp, 'owner', question]);
          const old = path === hidden ? keys.of(tx, path, opening, 'chat:work') : key;
          return [old, count, digest, name];
        });
        return [path, { chats: lines, beyond }];
      }),
    );
    const old = putInput(tx, blobs, { ...handed, more: { counted } });
    const group = legacy.items[0];
    assert.ok(group);
    if (upgrade) {
      // The first recovery linked the card and only the files the owner could see.
      assert.ok(legacy.card);
      legacy.earlierKeys = [];
      group.of = group.notes.slice(0, 200).map((name) => {
        const seen = files.get(group.source + name);
        assert.ok(seen);
        return seen.chats.map(({ key, digest, name }) => markOf(tx, { key, digest, name }, 'work'));
      });
      group.of.push('many');
    } else {
      delete legacy.card;
      delete group.of;
    }
    tx.prepare('UPDATE imports SET source_blob = ?, known_by = NULL, report = ? WHERE id = ?').run([
      old,
      JSON.stringify(legacy),
      id,
    ]);
    blobs.dropNow(tx, blob);
  });

  if (upgrade) await before.d.stop();
  const x = upgrade ? await importStart(t, { root: before.d.root }) : before;
  const recovered = stored(x, id);
  if (upgrade) {
    const again = x.d.store.tx((tx) => recoverReports(tx, x.d.host.port('blobs')));
    assert.equal(again, false);
  }
  await bringAgain(x, { root: oldFolder(t, { 'sessions/main.json': both }) });
  const remove = async (answer: string) => {
    const [row] = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', answer);
    assert.ok(row);
    await purge(x, 'och:' + String(row['chat']));
  };
  await remove('Noon.');
  assert.deepEqual(
    input(x, id)
      .files.get(hidden)
      ?.chats.map((c) => c.name),
    ['', 'Pieron'],
  );
  await remove('Dusk.');
  const left = input(x, id).files;
  assert.equal(left.has(hidden), false);
  assert.deepEqual(new Set(left.keys()), new Set(others));
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.deepEqual((await ended(x.d, id)).report.items[0]?.notes, report.items[0]?.notes);
  if (upgrade) {
    assert.equal(recovered.card, legacy.card);
    assert.deepEqual(recovered.earlierKeys, []);
    const of = recovered.items[0]?.of;
    assert.equal(of?.length, 201);
    assert.deepEqual(of?.slice(0, 200), legacy.items[0]?.of?.slice(0, 200));
    if (shortened) {
      assert.equal(of?.[200], 'many');
      assert.equal(recovered.items[0]?.talks?.length, 2);
    } else assert.equal(of?.[200]?.length, 2);
    assert.deepEqual(stored(x, id), recovered);
  }
}

test('chats.earlier: the second changed-key purge removes file 201 beyond the names in the report', (t) =>
  twoPurges(t, false));

test('chats.earlier: upgrading a linked group before two changed-key purges recovers file 201', (t) =>
  twoPurges(t, true));

test('chats.earlier: a shortened count retains both aliases of the other hidden file', (t) =>
  twoPurges(t, true, true));

async function partialKeep(t: TestContext, omitted: boolean): Promise<void> {
  const before = await importStart(t);
  const group = (which: string, lines = 2) =>
    Object.fromEntries(
      Array.from({ length: 200 }, (_, n): [string, string] => [
        `sessions/2026-02-01 ${which} ${n}.jsonl`,
        talkOf(lines, `${which} ${n}`),
      ]),
    );
  const originals = group('changed');
  const hidden = 'sessions/2026-01-01 berth.jsonl';
  const absent = 'sessions/2025-11-01 old.jsonl';
  const previous = { [absent]: talkOf(2, 'the old pier') };
  if (omitted) await bringAgain(before, { root: oldFolder(t, previous) });
  const root = oldFolder(t, {
    ...originals,
    ...group('kept'),
    [hidden]: talkOf(2, 'the berth'),
    ...(omitted ? previous : {}),
  });
  const list = await before.bring({ root });
  if (omitted) {
    assert.equal(input(before, list.id).files.size, 402);
    rmSync(join(root, absent));
  }
  for (const [path, text] of Object.entries(group('changed', 1))) writeFileSync(join(root, path), text);
  const late = 'sessions/2025-12-01 late.jsonl';
  const arrival = talkOf(2, 'the late arrival');
  writeFileSync(join(root, late), arrival);
  const keep = await before.keepChats(list.id);
  assert.equal(keep.report.partial, true);
  assert.equal(keep.report.chats?.kept, 201);
  const kept = keep.report.items.find((i) => i.outcome === 'proposed');
  const changed = keep.report.items.find((i) => i.reason === 'changed');
  for (const item of [kept, changed]) {
    assert.equal(item?.files, 201);
    assert.equal(item?.notes[200], 'and 1 more');
  }
  assert.equal(before.count('SELECT count(source_blob) FROM imports WHERE id = ?', list.id), 1);
  // A new list sees the late arrival too. Its two summaries have complete but unassigned counts.
  const full = await before.bring({ root });
  assert.deepEqual(
    full.report.items.map((item) => item.files),
    [201, 201],
  );
  before.d.store.tx((tx) => {
    tx.prepare(
      `UPDATE imports SET known_by = NULL, report = json_remove(report, '$.card', '$.items[0].of', '$.items[1].of')
       WHERE id IN (?, ?, ?)`,
    ).run([list.id, keep.id, full.id]);
  });
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  const recovered = stored(x, keep.id);
  const complete = stored(x, full.id);
  assert.deepEqual((await ended(x.d, full.id)).report.items, full.report.items);
  const again = await x.bring({ root: oldFolder(t, originals) });
  const other = await x.keepChats(again.id);
  assert.equal(other.report.chats?.kept, 200);
  if (omitted) {
    await bringAgain(x, { root: oldFolder(t, { [late]: arrival }) });
    const [old] = x.d.rows("SELECT chat FROM imported_chats WHERE text = 'Line 0 of the old pier.'");
    assert.ok(old);
    await purge(x, 'och:' + String(old['chat']));
  }
  await purge(x, other.id);
  const [row] = x.d.rows("SELECT chat FROM imported_chats WHERE text = 'Line 0 of the berth.'");
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  const { items } = (await ended(x.d, keep.id)).report;
  const remaining = items.find((i) => i.reason === 'changed');
  assert.equal(
    x.count("SELECT count(*) FROM imported_chats WHERE text = 'Line 0 of the late arrival.'"),
    omitted ? 1 : 0,
  );
  assert.equal(remaining?.source, 'sessions/');
  const removed = 'a file whose conversations were removed';
  assert.deepEqual(remaining?.notes.slice(0, 200), Array<string>(200).fill(removed));
  assert.equal(remaining?.notes[200], 'and 1 more');
  assert.deepEqual(
    items.find((i) => i.outcome === 'proposed'),
    kept,
  );
  assert.equal(input(x, list.id).files.size, 200);
  assert.equal(recovered.items.find((i) => i.reason === 'changed')?.of?.[200], 'many');
  if (omitted) {
    // Even the last key of the keep says nothing about the late arrival it left out.
    const visible = x.d.rows('SELECT DISTINCT chat FROM imported_chats WHERE import_id = ?', keep.id);
    assert.equal(visible.length, 200);
    await purge(x, ...visible.map((v) => 'och:' + String(v['chat'])));
    const after = (await ended(x.d, keep.id)).report.items;
    assert.equal(after.find((i) => i.reason === 'changed')?.source, 'sessions/');
    assert.equal(after.find((i) => i.outcome === 'proposed')?.source, removed);
    return;
  }
  const marks = complete.items.flatMap((i) =>
    [i.talks, ...(i.of ?? [])].flatMap((v) => (Array.isArray(v) ? v : [])),
  );
  assert.equal(marks.length, 402);
  assert.equal(new Set(marks).size, 402);
  const proposed = async () => {
    const { report } = await ended(x.d, full.id);
    return report.items.find((i) => i.outcome === 'proposed');
  };
  const waiting = await proposed();
  assert.equal(waiting?.source, 'sessions/');
  assert.deepEqual(waiting?.notes, remaining?.notes);
  const last = await x.bring({ root: oldFolder(t, { [late]: arrival }) });
  await purge(x, (await x.keepChats(last.id)).id);
  assert.equal((await proposed())?.source, removed);
  assert.equal(input(x, full.id).files.size, 200);
}

test('chats.earlier: two truncated groups cannot both claim the only hidden count', (t) =>
  partialKeep(t, false));

test('chats.earlier: an omitted file cannot stand for a late arrival even with matching totals', (t) =>
  partialKeep(t, true));

test('chats.earlier: a released attempt upgrades its last mark from the linked list', async (t) => {
  const before = await importStart(t);
  const files = Object.fromEntries(
    Array.from({ length: 201 }, (_, n) => [`sessions/pier ${n}.jsonl`, talkOf(2, `pier ${n}`)]),
  );
  const root = oldFolder(t, files);
  const list = await before.bring({ root });
  rmSync(root, { recursive: true });
  const attempts = [await before.keepChats(list.id), await before.keepChats(list.id)];
  assert.equal(input(before, list.id).files.size, 201);
  assert.equal(before.count('SELECT count(*) FROM imported_chats'), 0);
  for (const { id } of attempts) {
    assert.equal(before.count('SELECT count(source_blob) FROM imports WHERE id = ?', id), 0);
    const legacy = stored(before, id);
    const group = legacy.items[0];
    assert.equal(group?.files, 201);
    assert.equal(group.of?.length, 201);
    legacy.earlierKeys = [];
    group.of[200] = 'many';
    before.d.store.tx((tx) => {
      tx.prepare('UPDATE imports SET known_by = NULL, report = ? WHERE id = ?').run([
        JSON.stringify(legacy),
        id,
      ]);
    });
  }
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  const again = await x.bring({ root: oldFolder(t, files) });
  const kept = await x.keepChats(again.id);
  assert.equal(kept.report.chats?.kept, 201);
  await purge(x, kept.id);
  for (const { id } of attempts) {
    const group = (await ended(x.d, id)).report.items[0];
    assert.equal(group?.notes[200], 'and 1 more');
    assert.equal(group?.source, 'a file whose conversations were removed');
  }
});
