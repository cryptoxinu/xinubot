import assert from 'node:assert/strict';
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { type ImportLab, bringAgain, importStart, purge } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';
import { tempRoot } from '../support/temp-store.ts';

const path = 'sessions/main.json';
const time = '2026-05-02T07:00:00Z';
const question = 'When is the tide?';
const short = ['Noon.'];
const long = [...short, 'Which pier?'];
const sibling = ['Dusk.'];

function file(...answers: string[][]): string {
  return JSON.stringify({
    conversations: answers.map((answer) => ({
      id: 'main',
      messages: [
        { role: 'user', content: question, timestamp: time },
        ...answer.map((content, i) => ({ role: i % 2 === 0 ? 'assistant' : 'user', content })),
      ],
    })),
  });
}

function history(x: ImportLab): unknown[][] {
  return x.d
    .rows('SELECT chat, position, text FROM imported_chats ORDER BY chat, position')
    .map((r) => [r['chat'], r['position'], r['text']]);
}

function chatOf(x: ImportLab, text: string): string {
  const rows = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', text);
  assert.equal(rows.length, 1);
  return String(rows[0]?.['chat']);
}

for (const [name, next] of Object.entries({
  alone: [long],
  first: [long, short],
  last: [short, long],
  absent: [short],
})) {
  test(`chats.branches: the longer answer removed before 0176 comes ${name}`, async (t) => {
    const x = await importStart(t);
    const root = oldFolder(t, { [path]: file(short, long) });
    await bringAgain(x, { root });
    assert.equal(history(x).length, 5);
    const removed = chatOf(x, 'Which pier?');
    await purge(x, 'och:' + removed);
    // Before 0176 only the short key survived the purge, with no opening aliases.
    x.d.store.tx((tx) => {
      tx.prepare('UPDATE import_items SET said_begins = NULL').run([]);
      tx.prepare('DELETE FROM imported_chats_gone WHERE chat <> ?').run([shortOf(removed)]);
    });
    const kept = chatOf(x, 'Noon.');
    writeFileSync(join(root, path), file(...next));
    const { id, report } = await x.bring({ root });
    if ((await x.list(id)).conversations !== undefined) await x.keepChats(id);
    assert.deepEqual(history(x), [
      [kept, 0, question],
      [kept, 1, 'Noon.'],
    ]);
    assert.equal(report.items[0]?.outcome, name === 'alone' ? 'skipped' : 'unchanged');
  });
}

test('chats.branches: an earlier whole import is replayed before either key exists in the backup', async (t) => {
  const x = await importStart(t);
  const opening = JSON.stringify(['main', time, 'owner', question]);
  const keys = x.d.store.readTx((r) =>
    [opening, opening + '1'].map((s) => new Keys('', () => 0).of(r, '', s, 'chat:work')),
  );
  // The writer at 777508d768 grouped the two whole keys into one ledger digest.
  await replay(x, 'imp_01JZ0000000000000000000000', keys);
  assert.equal(x.count('SELECT count(*) FROM import_items'), 0);
  assert.equal(x.count('SELECT count(*) FROM imported_chats_gone'), 2);
  const other = file(['Dawn.']).replace('"main"', '"other"');
  const root = oldFolder(t, { [path]: file(sibling, short), 'sessions/other.json': other });
  await bringAgain(x, { root });
  const kept = chatOf(x, 'Dawn.');
  assert.deepEqual(history(x), [
    [kept, 0, question],
    [kept, 1, 'Dawn.'],
  ]);
});

test('chats.branches: a shorter copy crosses a blank left by an earlier message purge', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(sibling, [...long, 'North pier.']) });
  await bringAgain(x, { root });
  const kept = chatOf(x, 'North pier.');
  const [one] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'Noon.'");
  assert.ok(one);
  await purge(x, String(one['id']));
  x.d.store.tx((tx) => {
    tx.prepare('UPDATE import_items SET said_begins = NULL WHERE key = ?').run([kept]);
    tx.prepare('DELETE FROM imported_chats_gone WHERE chat <> ?').run([shortOf(kept)]);
  });
  await purge(x, 'och:' + chatOf(x, 'Dusk.'));
  const full = [...long, 'North pier.'];
  for (const answers of [[long], [long, sibling], [sibling, long], [full, long], [long, full]]) {
    writeFileSync(join(root, path), file(...answers));
    await bringAgain(x, { root });
    assert.deepEqual(history(x), [
      [kept, 0, question],
      [kept, 1, ''],
      [kept, 2, 'Which pier?'],
      [kept, 3, 'North pier.'],
    ]);
  }
  const different = ['At dawn.', 'Which harbour?'];
  writeFileSync(join(root, path), file(different, long));
  await bringAgain(x, { root });
  assert.notEqual(chatOf(x, 'Which harbour?'), kept);
  assert.equal(history(x).length, 7);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text IN ('Noon.', 'Dusk.')"), 0);
});

/** Reapply the line as written before 0176, with only the original short keys and positions. */
async function replay(x: ImportLab, ref: string, keys: string[], span = '0-'): Promise<void> {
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
  assert.equal(x.count('SELECT count(*) FROM imported_chats_gone'), keys.length);
}

for (const [when, before, middle] of [
  ['after the first answer', true, [sibling]],
  ['before both imports', false, [sibling]],
  [
    'after the first answer with many intervening branches',
    true,
    Array.from({ length: 80 }, (_, i) => [`Pier ${i}.`]),
  ],
] as const) {
  test(`chats.branches: a snapshot ${when} and a later ledger entry`, async (t) => {
    const first = await importStart(t);
    const root = oldFolder(t, { [path]: file(short) });
    if (before) await bringAgain(first, { root });
    const saved = history(first);
    await first.d.stop();
    const copy = tempRoot(t);
    cpSync(first.d.root, copy, { recursive: true });
    const later = await importStart(t, { root: copy, secrets: Object.fromEntries(first.d.mac.secrets) });
    if (!before) await bringAgain(later, { root });
    const kept = chatOf(later, 'Noon.');
    writeFileSync(join(root, path), file(short, ...middle, long));
    const tap = await later.keepChats((await later.bring({ root })).id);
    const removed = chatOf(later, 'Which pier?');
    const opening = JSON.stringify(['main', time, 'owner', question]);
    const keyAt = (n: number) =>
      later.d.store.readTx((r) => new Keys('', () => 0).of(r, '', opening + (n || ''), 'chat:work'));
    assert.equal(kept, keyAt(0));
    assert.equal(removed, keyAt(middle.length + 1));
    const brought = later.d.rows('SELECT DISTINCT chat FROM imported_chats WHERE import_id = ?', tap.id);
    assert.deepEqual(
      brought.map((r) => String(r['chat'])).sort(),
      middle
        .map((_, i) => keyAt(i + 1))
        .concat(removed)
        .sort(),
    );
    const purged = before ? [removed] : [keyAt(1), removed];
    await later.d.stop();

    const x = await importStart(t, { root: first.d.root });
    await replay(x, before ? 'och:' + removed : tap.id, purged);
    assert.deepEqual(history(x), saved);
    writeFileSync(join(root, path), file(long));
    const { id } = await x.bring({ root });
    const offered = (await x.list(id)).conversations;
    if (offered?.state === 'open') await x.keepChats(id);
    assert.deepEqual(history(x), saved, 'the earlier snapshot must keep its original rows');
    assert.equal(offered, undefined, 'the list must not offer a deleted answer');
    const other = file(['Dawn.']).replace('"main"', '"other"');
    writeFileSync(join(root, path), other);
    await bringAgain(x, { root });
    assert.notEqual(chatOf(x, 'Dawn.'), kept);
  });
}

test('chats.branches: one positional entry applies to the full and shorter copies together', async (t) => {
  const x = await importStart(t);
  const full = [...long, 'North pier.'];
  const root = oldFolder(t, { [path]: file(full) });
  await bringAgain(x, { root });
  const kept = chatOf(x, 'North pier.');
  const [one] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'Noon.'");
  assert.ok(one);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await replay(x, String(one['id']), [kept], '1-1');
  const saved = [
    [kept, 0, question],
    [kept, 1, ''],
    [kept, 2, 'Which pier?'],
    [kept, 3, 'North pier.'],
  ];
  assert.deepEqual(history(x), saved);
  for (const answers of [[full, long], [long, full], [long]]) {
    writeFileSync(join(root, path), file(...answers));
    await bringAgain(x, { root });
    assert.deepEqual(history(x), saved, 'both copies must observe the same blank');
  }
  writeFileSync(join(root, path), file([...full, 'Thanks.'], long, sibling));
  await bringAgain(x, { root });
  assert.equal(chatOf(x, 'Thanks.'), kept);
  assert.notEqual(chatOf(x, 'Dusk.'), kept);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
});
