import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { type ImportLab, bringAgain, importStart } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

const path = 'sessions/main.json';
const time = '2026-05-02T07:00:00Z';
const question = 'When is the tide?';
const opening = JSON.stringify(['main', time, 'owner', question]);

function ordinal(x: ImportLab, n: number): string {
  return x.d.store.readTx((r) => new Keys('', () => 0).of(r, '', opening + (n || ''), 'chat:work'));
}

function file(...answers: string[][]): string {
  return JSON.stringify({
    conversations: answers.map((answer) => ({
      id: 'main',
      messages: [
        { role: 'user', content: question, timestamp: time },
        ...answer.map((content, i) => ({
          role: i % 2 === 0 ? 'assistant' : 'user',
          content,
          ...(content === 'Dusk.' ? { timestamp: '2026-05-03' } : {}),
        })),
      ],
    })),
  });
}

async function replay(x: ImportLab, ref: string, keys: string[], span: string): Promise<void> {
  const line: PurgeEntry = {
    v: 1,
    kind: 'purge',
    tombstoneId: 'tmb_01JZ0000000000000000000001',
    at: x.d.host.clock.now(),
    refs: [ref],
    digests: [`imported_chats:${keys.map(shortOf).sort().join('')}:${span}`],
    gitObjects: [],
    keepOldSets: false,
  };
  await x.d.host.port('revocationLedger').append(line);
  await x.d.host.port('purger').reapply(line);
}

test('chats.legacy: a retained answer across a sorted gap gets position two after restart', async (t) => {
  const before = await importStart(t);
  const first = ['Noon.', 'Which pier?', 'North pier.'];
  const root = oldFolder(t, { [path]: file(first) });
  await bringAgain(before, { root });
  writeFileSync(join(root, path), file(first, ['Later.'], ['Dusk.']));
  const { chatCount, chatsCounted } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount, chatsCounted }));
  Object.assign(LIMITS, { chatCount: 1 });
  const count = await before.bring({ root });
  assert.equal(count.report.chats?.leftOut, 2);
  await before.keepChats(count.id);
  Object.assign(LIMITS, { chatCount });

  const blank = ordinal(before, 0);
  const sibling = ordinal(before, 2);
  const [row] = before.d.rows("SELECT id FROM imported_chats WHERE chat = ? AND text = 'Noon.'", blank);
  assert.ok(row);
  const other = oldFolder(t, { [path]: file(['Dusk.']) });
  await bringAgain(before, { root: other, space: 'personal' });
  // A backup with transcript digests but no opening marks. Migration 0209 leaves both families null.
  before.d.store.tx((tx) =>
    tx.prepare('UPDATE import_items SET said_begins = NULL, said_family = NULL').run([]),
  );
  await replay(before, String(row['id']), [blank], '1-1');
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE key = ?', ordinal(x, 1)), 0);
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE said_family IS NULL AND said_count > 0'), 3);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE chat = ? AND text = 'Dusk.'", sibling), 1);
  // The identical transcript in another space must not prolong the search beyond the local keys.
  Object.assign(LIMITS, { chatsCounted: 64_000 });
  writeFileSync(join(root, path), file(['Dusk.', 'Which pier?']));
  await bringAgain(x, { root });
  assert.deepEqual(
    x.d
      .rows('SELECT position, text FROM imported_chats WHERE chat = ? ORDER BY position', sibling)
      .map((r) => [r['position'], r['text']]),
    [
      [0, question],
      [1, 'Dusk.'],
      [2, 'Which pier?'],
    ],
  );
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal'"), 2);
  const linked = 'SELECT count(*) FROM import_items WHERE key = ? AND said_family = ?';
  assert.equal(x.count(linked, sibling, blank), 1);
});

async function restoredGap(t: TestContext, span = '1-1') {
  const before = await importStart(t);
  const original = ['Noon.', 'Which pier?', 'North pier.'];
  const sibling = ['Dusk.', 'Which beach?', 'East beach.'];
  const root = oldFolder(t, { [path]: file(original, ['Later.'], sibling) });
  const { chatCount, chatsCounted } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount, chatsCounted }));
  Object.assign(LIMITS, { chatCount: 1 });
  const count = await before.bring({ root });
  assert.equal(count.report.chats?.leftOut, 2);
  await before.keepChats(count.id);
  Object.assign(LIMITS, { chatCount, chatsCounted: 64_000 });

  const blank = ordinal(before, 0);
  const gap = ordinal(before, 1);
  const kept = ordinal(before, 2);
  // A longer transcript with a different opening must not keep all 1,000 probes busy.
  const other = file(sibling).replace(question, 'When is the ferry?');
  await bringAgain(before, { root: oldFolder(t, { [path]: other }) });
  before.d.store.tx((tx) =>
    tx.prepare('UPDATE import_items SET said_begins = NULL, said_family = NULL').run([]),
  );
  assert.equal(before.count('SELECT count(*) FROM imported_chats WHERE chat = ?', kept), 4);
  assert.equal(before.count('SELECT count(*) FROM import_items WHERE key IN (?, ?)', blank, gap), 0);
  await replay(before, 'och_01JZ0000000000000000000002', [blank], span);
  await before.d.stop();

  const x = await importStart(t, { root: before.d.root });
  return { x, root, original, sibling, blank, gap, kept };
}

test('chats.legacy: a shorter copy across a gap leaves the restored position for its original', async (t) => {
  const { x, root, original, sibling, blank, gap, kept } = await restoredGap(t);
  writeFileSync(join(root, path), file(sibling.slice(0, 2)));
  const copy = await x.bring({ root });
  if ((await x.list(copy.id)).conversations?.state === 'open') await x.keepChats(copy.id);
  const afterCopy = x.count('SELECT count(*) FROM imported_chats WHERE chat = ?', blank);
  writeFileSync(join(root, path), file(original));
  await bringAgain(x, { root });
  const noon = x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'");
  assert.deepEqual([afterCopy, noon], [0, 0]);
  assert.equal(copy.report.items.find((i) => i.source === path)?.outcome, 'unchanged');
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE key = ?', gap), 0);
  assert.deepEqual(
    x.d.rows('SELECT text FROM imported_chats WHERE chat = ? ORDER BY position', blank).map((r) => r['text']),
    [question, 'Which pier?', 'North pier.'],
  );
  assert.equal(x.count('SELECT count(*) FROM imported_chats WHERE chat = ?', kept), 4);
});

for (const [copies, span, full] of [
  ['two shorter copies', '1-1', false],
  ['a full sibling and shorter copies', '1-1', true],
  ['two copies ending before the blank', '2-2', false],
  ['a full sibling and two copies ending before the blank', '2-2', true],
] as const) {
  test(`chats.legacy: ${copies} leave the restored position for the original after restart`, async (t) => {
    const { x, root, original, sibling, blank, gap, kept } = await restoredGap(t, span);
    const short = sibling.slice(0, span === '1-1' ? 2 : 1);
    const answers = full ? [sibling, short, sibling.slice(0, 1)] : [short, short];
    writeFileSync(join(root, path), file(...answers));
    const copy = await x.bring({ root });
    if ((await x.list(copy.id)).conversations?.state === 'open') await x.keepChats(copy.id);
    const afterCopy = x.count('SELECT count(*) FROM imported_chats WHERE chat = ?', blank);
    await x.d.stop();

    const y = await importStart(t, { root: x.d.root });
    writeFileSync(join(root, path), file(original));
    await bringAgain(y, { root });
    const erased = span === '1-1' ? 'Noon.' : 'Which pier?';
    assert.equal(y.count('SELECT count(*) FROM imported_chats WHERE text = ?', erased), 0, erased);
    assert.equal(afterCopy, 0);
    assert.equal(copy.report.items.find((i) => i.source === path)?.outcome, 'unchanged');
    assert.equal(y.count('SELECT count(*) FROM import_items WHERE key = ?', gap), 0);
    const messages = (key: string) =>
      y.d.rows('SELECT text FROM imported_chats WHERE chat = ? ORDER BY position', key).map((r) => r['text']);
    assert.deepEqual(messages(blank), [question, ...original.filter((text) => text !== erased)]);
    assert.deepEqual(messages(kept), [question, ...sibling]);
    writeFileSync(join(root, path), file([...sibling, 'What time?']));
    await bringAgain(y, { root });
    assert.deepEqual(messages(kept), [question, ...sibling, 'What time?']);
  });
}

async function restoredAnswer(t: TestContext, copies = 1) {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(...Array.from({ length: copies }, () => ['Dusk.'])) });
  await bringAgain(before, { root });
  const blank = ordinal(before, 0);
  assert.equal(before.count("SELECT count(*) FROM imported_chats WHERE text = 'Dusk.'"), copies);
  await replay(before, 'och_01JZ0000000000000000000002', [blank], '2-2');
  await before.d.stop();

  const x = await importStart(t, { root: before.d.root });
  return { x, root, blank };
}

test('chats.legacy: a unique restored answer continues beyond its own blank after restart', async (t) => {
  const { x, root, blank } = await restoredAnswer(t);
  const answer = ['Dusk.', 'Which pier?', 'North pier.'];
  writeFileSync(join(root, path), file(answer));
  await bringAgain(x, { root });
  const history = (lab: ImportLab) =>
    lab.d
      .rows('SELECT chat, position, text FROM imported_chats ORDER BY position')
      .map((r) => [r['chat'], r['position'], r['text']]);
  const saved = [
    [blank, 0, question],
    [blank, 1, 'Dusk.'],
    [blank, 3, 'North pier.'],
  ];
  assert.deepEqual(history(x), saved);
  await x.d.stop();

  const y = await importStart(t, { root: x.d.root });
  writeFileSync(join(root, path), file(['Dusk.', 'Which pier?', 'South pier.']));
  await bringAgain(y, { root });
  assert.deepEqual(history(y), saved);
  writeFileSync(join(root, path), file([...answer, 'Tomorrow?']));
  await bringAgain(y, { root });
  assert.deepEqual(history(y), [...saved, [blank, 4, 'Tomorrow?']]);
});

for (const first of ['Dusk.', 'Noon.']) {
  test(`chats.legacy: only the restored answer continues in a mixed file starting with ${first}`, async (t) => {
    const { x, root, blank } = await restoredAnswer(t);
    const dusk = ['Dusk.', 'Which pier?', 'North pier.'];
    const noon = ['Noon.', 'Which beach?', 'East beach.'];
    writeFileSync(join(root, path), first === 'Dusk.' ? file(dusk, noon) : file(noon, dusk));
    await bringAgain(x, { root });
    assert.deepEqual(
      x.d
        .rows('SELECT chat, position, text FROM imported_chats ORDER BY position')
        .map((r) => [r['chat'], r['position'], r['text']]),
      [
        [blank, 0, question],
        [blank, 1, 'Dusk.'],
        [blank, 3, 'North pier.'],
      ],
    );
  });
}

test('chats.legacy: competing extensions of a restored answer stay out in either order', async (t) => {
  const { x, root } = await restoredAnswer(t);
  const north = ['Dusk.', 'Which pier?', 'North pier.'];
  const east = ['Dusk.', 'Which beach?', 'East beach.'];
  for (const answers of [
    [north, east],
    [east, north],
  ]) {
    writeFileSync(join(root, path), file(...answers));
    const { id, report } = await x.bring({ root });
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.match(item.notes.join(' '), /2 conversations because .*earlier deletions/);
    assert.equal((await x.list(id)).conversations, undefined);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 2);
  }
});

test('chats.legacy: an unrelated answer cannot settle two competing continuations', async (t) => {
  const { x, root, blank } = await restoredAnswer(t);
  const north = ['Dusk.', 'Which pier?', 'North pier.'];
  const east = ['Dusk.', 'Which beach?', 'East beach.'];
  const other = ['Noon.', 'Which road?', 'West road.'];
  for (const answers of [
    [other, north, east],
    [east, other, north],
    [north, east, other],
  ]) {
    writeFileSync(join(root, path), file(...answers));
    const { id, report } = await x.bring({ root });
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.match(item.notes.join(' '), /3 conversations because .*earlier deletions/);
    assert.equal((await x.list(id)).conversations, undefined);
    assert.deepEqual(
      x.d
        .rows('SELECT chat, position, text FROM imported_chats ORDER BY position')
        .map((r) => [r['chat'], r['position'], r['text']]),
      [
        [blank, 0, question],
        [blank, 1, 'Dusk.'],
      ],
    );
  }
});

test('chats.legacy: identical saved answers cannot identify which one continued', async (t) => {
  const { x, root } = await restoredAnswer(t, 2);
  const north = ['Dusk.', 'Which pier?', 'North pier.'];
  for (const answers of [
    [['Dusk.'], ['Dusk.'], north],
    [north, ['Dusk.'], ['Dusk.']],
  ]) {
    writeFileSync(join(root, path), file(...answers));
    const { id, report } = await x.bring({ root });
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.match(item.notes.join(' '), /one conversation because .*earlier deletions/);
    assert.equal((await x.list(id)).conversations, undefined);
    assert.equal(x.count('SELECT count(*) FROM imported_chats'), 4);
  }
});

test('chats.legacy: a restored digest ending before the blank leaves a different answer out', async (t) => {
  const { x, root, blank } = await restoredAnswer(t);
  writeFileSync(join(root, path), file(['Noon.', 'Which pier?', 'North pier.']));
  await bringAgain(x, { root });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Which pier?'"), 0);
  assert.deepEqual(
    x.d.rows('SELECT text FROM imported_chats WHERE chat = ? ORDER BY position', blank).map((r) => r['text']),
    [question, 'Dusk.'],
  );
});

test('chats.legacy: personal conversations do not use the work lookup allowance', async (t) => {
  const x = await importStart(t);
  const answers = Array.from({ length: 9 }, (_, i) => [`Answer ${i}.`]);
  await bringAgain(x, { root: oldFolder(t, { [path]: file(...answers) }), space: 'personal' });
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL, said_family = NULL').run([]));
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE said_family IS NULL AND said_count > 0'), 9);
  await replay(x, 'och_01JZ0000000000000000000002', [ordinal(x, 0)], '1-1');
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 2 });
  const root = oldFolder(t, { [path]: file(['Noon.', 'Which pier?']) });
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  await x.keepChats(id);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'personal'"), 18);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE space = 'work'"), 2);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
});

test('chats.legacy: cached and indexed candidates share one allowance across files', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: file(['Noon.'], ['Later.']) }) });
  const removed = [4, 6, 8].map((n) => ordinal(x, n));
  await replay(x, 'imp_01JZ0000000000000000000000', removed, '0-');
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  // Five candidates fit once. Neither source alone would use up eight places in two files.
  Object.assign(LIMITS, { chatCount: 2 });
  const newest = 'sessions/2026-05-10.json';
  const older = 'sessions/2026-05-01.json';
  const root = oldFolder(t, { [newest]: file(['Noon.']), [older]: file(['Noon.']) });
  const { report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === newest)?.outcome, 'unchanged');
  const skipped = report.items.find((i) => i.source === older);
  assert.equal(skipped?.reason, 'over_limit');
  assert.match(skipped.notes.join(' '), /earlier deletions/);
});
