import assert from 'node:assert/strict';
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { matchBranches } from '../../src/bots/import/chats/claims.ts';
import { type SeenFile, asCounted, countedIn } from '../../src/bots/import/chats/counted.ts';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { withoutGone } from '../../src/bots/import/chats/names.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import type { ImportReport } from '../../src/bots/import/types.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { type ImportLab, bringAgain, ended, importStart, isKept, purge } from '../support/import-lab.ts';
import { until } from '../support/model-lab.ts';
import { oldFolder, oldZip } from '../support/old-assistant.ts';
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

const full = [...long, 'North pier.'];
const extended = [...full, 'Thanks.'];
const opening = JSON.stringify(['main', time, 'owner', question]);

function ordinal(x: ImportLab, n: number): string {
  return x.d.store.readTx((r) => new Keys('', () => 0).of(r, '', opening + (n || ''), 'chat:work'));
}

for (const [what, answers] of Object.entries({
  duplicate: [full, full],
  continuation: [full, extended],
  reversed: [extended, full],
})) {
  test(`chats.branches: a historical blank follows every ${what} after restart`, async (t) => {
    const before = await importStart(t);
    const root = oldFolder(t, { [path]: file(full) });
    await bringAgain(before, { root });
    const key = chatOf(before, 'North pier.');
    const [one] = before.d.rows("SELECT id FROM imported_chats WHERE text = 'Noon.'");
    assert.ok(one);
    before.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
    await replay(before, String(one['id']), [key], '1-1');
    const saved = history(before);
    await before.d.stop();
    const x = await importStart(t, { root: before.d.root });
    writeFileSync(join(root, path), file(...answers));
    const { id } = await x.bring({ root });
    const offered = (await x.list(id)).conversations;
    if (offered?.state === 'open') await x.keepChats(id);
    assert.deepEqual(history(x), what === 'duplicate' ? saved : [...saved, [key, 4, 'Thanks.']]);
    assert.equal(offered?.count, what === 'duplicate' ? undefined : 1);
    assert.equal((await x.list((await x.bring({ root })).id)).conversations, undefined);
  });
}

for (const n of [0, 2]) {
  test(`chats.branches: a position at ordinal ${n} predates all restored rows`, async (t) => {
    const before = await importStart(t);
    const key = ordinal(before, n);
    await replay(before, 'och_01JZ0000000000000000000002', [key], '1-1');
    await before.d.stop();
    const x = await importStart(t, { root: before.d.root });
    const root = oldFolder(t, { [path]: file(long, full) });
    const { id } = await x.bring({ root });
    const offered = (await x.list(id)).conversations;
    if (offered?.state === 'open') await x.keepChats(id);
    const saved = [
      [key, 0, question],
      [key, 2, 'Which pier?'],
      [key, 3, 'North pier.'],
    ];
    assert.deepEqual(history(x), saved);
    assert.equal(offered?.count, 1);
    writeFileSync(join(root, path), file(full, long));
    assert.equal((await x.list((await x.bring({ root })).id)).conversations, undefined);
    assert.deepEqual(history(x), saved);
  });
}

test('chats.branches: a sorted count leaves a gap before a retained ledger key', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(short) });
  await bringAgain(before, { root });
  const saved = history(before);
  const later = file(short, sibling, long).replace('"Which pier?"', '"Which pier?","timestamp":"2026-05-03"');
  writeFileSync(join(root, path), later);
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  const count = await before.bring({ root });
  assert.equal(count.report.chats?.leftOut, 2);
  const tap = await before.keepChats(count.id);
  Object.assign(LIMITS, { chatCount });
  const removed = ordinal(before, 2);
  assert.equal(chatOf(before, 'Which pier?'), removed);
  assert.equal(before.count('SELECT count(*) FROM import_items WHERE key = ?', ordinal(before, 1)), 0);
  before.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  await replay(x, tap.id, [removed]);
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE key = ?', removed), 1);
  assert.deepEqual(history(x), saved);
  writeFileSync(
    join(root, path),
    file(long).replace('"Which pier?"', '"Which pier?","timestamp":"2026-05-03"'),
  );
  const { id } = await x.bring({ root });
  const offered = (await x.list(id)).conversations;
  if (offered?.state === 'open') await x.keepChats(id);
  assert.deepEqual(history(x), saved);
  assert.equal(offered, undefined);
});

test('chats.branches: an unresolved older key still leaves room for ten unrelated dated ids', async (t) => {
  const x = await importStart(t);
  const removed = ordinal(x, 2);
  await replay(x, 'och:' + removed, [removed]);
  const conversations = Array.from({ length: 10 }, (_, id) => ({
    id,
    messages: [{ role: 'user', content: 'Q', timestamp: time }],
  }));
  const root = oldFolder(t, { [path]: JSON.stringify({ conversations }) });
  const { id, report } = await x.bring({ root });
  assert.equal(report.chats?.leftOut, 0);
  assert.equal((await x.list(id)).conversations?.count, 10);
  await x.keepChats(id);
  assert.equal(history(x).length, 10);
});

test('chats.branches: matching shorter answers does bounded work per branch', async (t) => {
  const x = await importStart(t);
  const size = 180;
  const answers = Array.from({ length: size }, (_, i) => [`Answer ${i}`, 'More.']);
  await bringAgain(x, { root: oldFolder(t, { [path]: file(...answers) }) });
  const [row] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'More.' LIMIT 1");
  assert.ok(row);
  await purge(x, String(row['id']));
  let reads = 0;
  const slots = answers.map((_, i) => ({ byId: ordinal(x, i), byPath: 'path-' + i }));
  const branches = answers.map((_, i) => {
    const said = [
      { who: 'owner', text: question, on: time, at: Date.parse(time) },
      { who: 'assistant', text: `Answer ${size - 1 - i}`, at: null },
    ] as const;
    return {
      ...slots[i]!,
      opening,
      idOpening: opening,
      begins: [],
      missing: [],
      get said() {
        reads++;
        return said;
      },
    };
  });
  x.d.store.readTx((r) => matchBranches(r, branches, [], () => ({ byPath: 'extra', byId: null })));
  assert.deepEqual(
    branches.map((b) => b.byId),
    slots.map((s) => s.byId).reverse(),
  );
  assert.ok(reads <= 25 * size, `${reads} inspections for ${size} branches`);
});

test('chats.branches: conflicting continuations cannot claim one historical blank by order', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(full, sibling) });
  await bringAgain(x, { root });
  const key = chatOf(x, 'North pier.');
  const [one] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'Noon.'");
  assert.ok(one);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await replay(x, String(one['id']), [key], '1-1');
  const saved = history(x);
  const other = [...full, 'A different ending.'];
  const survivor = [...sibling, 'And tomorrow?'];
  for (const answers of [
    [extended, survivor, other],
    [other, survivor, extended],
  ]) {
    writeFileSync(join(root, path), file(...answers));
    const { id, report } = await x.bring({ root });
    assert.equal((await x.list(id)).conversations?.count, 1);
    assert.equal(report.chats?.leftOut, 2);
    assert.deepEqual(history(x), saved);
  }
  await bringAgain(x, { root });
  assert.equal(chatOf(x, 'And tomorrow?'), chatOf(x, 'Dusk.'));
  assert.equal(history(x).length, saved.length + 1);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
});

async function eraseNoon(x: ImportLab): Promise<void> {
  const [one] = x.d.rows("SELECT id, chat FROM imported_chats WHERE text = 'Noon.'");
  assert.ok(one);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await replay(x, String(one['id']), [String(one['chat'])], '1-1');
}

test('chats.branches: a protected prefix survives a later ending and restart', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(full) });
  await bringAgain(before, { root });
  await eraseNoon(before);
  writeFileSync(join(root, path), file(extended));
  await bringAgain(before, { root });
  assert.equal(chatOf(before, 'Thanks.'), ordinal(before, 0));
  const saved = history(before);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  const other = [...full, 'A different ending.'];
  for (const answers of [[extended, other], [other, extended], [other]]) {
    writeFileSync(join(root, path), file(...answers));
    const { id } = await x.bring({ root });
    const offered = (await x.list(id)).conversations;
    if (offered?.state === 'open') await x.keepChats(id);
    assert.deepEqual(history(x), saved, 'a new ending must not restore the erased answer');
    assert.equal(offered, undefined);
  }
});

test('chats.branches: a verified sibling continuation takes precedence over a blank', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(full, sibling) });
  await bringAgain(x, { root });
  const kept = chatOf(x, 'Dusk.');
  await eraseNoon(x);
  writeFileSync(join(root, path), file([...sibling, 'Which pier?']));
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  await x.keepChats(id);
  assert.deepEqual(
    history(x).filter(([key]) => key === kept),
    [
      [kept, 0, question],
      [kept, 1, 'Dusk.'],
      [kept, 2, 'Which pier?'],
    ],
  );
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
});

test('chats.branches: a fresh answer uses the gap before a removed ordinal', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(short) });
  await bringAgain(x, { root });
  const later = file(short, sibling, ['Midnight.']).replace(
    '"Midnight."',
    '"Midnight.","timestamp":"2026-05-03"',
  );
  writeFileSync(join(root, path), later);
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  await bringAgain(x, { root });
  Object.assign(LIMITS, { chatCount });
  const removed = ordinal(x, 2);
  assert.equal(chatOf(x, 'Midnight.'), removed);
  assert.equal(x.count('SELECT count(*) FROM import_items WHERE key = ?', ordinal(x, 1)), 0);
  await purge(x, 'och:' + removed);
  writeFileSync(join(root, path), file(['Dawn.']));
  await bringAgain(x, { root });
  assert.equal(chatOf(x, 'Dawn.'), ordinal(x, 1));
  assert.equal(chatOf(x, 'Noon.'), ordinal(x, 0));
  writeFileSync(join(root, path), later);
  await bringAgain(x, { root });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Midnight.'"), 0);
});

test('chats.branches: eleven untimed ids in a dated file fit beside an unresolved key', async (t) => {
  const x = await importStart(t);
  const removed = ordinal(x, 2);
  await replay(x, 'och:' + removed, [removed]);
  const conversations = Array.from({ length: 11 }, (_, id) => ({
    id,
    messages: [{ role: 'user', content: 'Q' }],
  }));
  const root = oldFolder(t, { 'sessions/2026-05-02.json': JSON.stringify({ conversations }) });
  // Each pass exhaustively checks three families of keys for every opening.
  const finish = (id: string): Promise<void> =>
    until(
      'the sparse import ends',
      () => x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'reading'", id) === 0,
      180_000,
    );
  const count = await x.d.phone.change('POST', '/imports', {
    kind: 'folder',
    input: { space: 'work', root },
  });
  const id = count['importId'];
  assert.ok(typeof id === 'string');
  await finish(id);
  assert.equal((await x.list(id)).conversations?.count, 11);
  const tap = await x.d.phone.change('POST', `/imports/${id}/keep`, { proposalIds: [], conversations: true });
  assert.ok(typeof tap['importId'] === 'string');
  await finish(tap['importId']);
  assert.equal(history(x).length, 11);
});

test('chats.branches: an opening alone cannot claim a different ending past a protected prefix', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(full, []) });
  await bringAgain(x, { root });
  await eraseNoon(x);
  writeFileSync(join(root, path), file(extended));
  await bringAgain(x, { root });
  assert.equal(chatOf(x, 'Thanks.'), ordinal(x, 0));
  const saved = history(x);
  writeFileSync(join(root, path), file(extended, [...full, 'A different ending.']));
  await bringAgain(x, { root });
  assert.deepEqual(history(x), saved);
});

test('chats.branches: a sibling must cover every blank it crosses', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(full, sibling) });
  await bringAgain(x, { root });
  const [one] = x.d.rows("SELECT id, chat FROM imported_chats WHERE text = 'Noon.'");
  assert.ok(one);
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_begins = NULL').run([]));
  await replay(x, String(one['id']), [String(one['chat'])], '1-2');
  const saved = history(x);
  writeFileSync(join(root, path), file([...sibling, 'Which pier?']));
  await bringAgain(x, { root });
  assert.deepEqual(history(x), saved);
});

test('chats.branches: whole removal keeps the earlier protected opening after restart', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(full) });
  await bringAgain(before, { root });
  await eraseNoon(before);
  const eight = [...full, 'Thanks.', 'Welcome.', 'Tomorrow?', 'Later.'];
  writeFileSync(join(root, path), file(eight));
  await bringAgain(before, { root });
  const key = chatOf(before, 'Later.');
  assert.equal(key, ordinal(before, 0));
  await purge(before, 'och:' + key);
  assert.deepEqual(history(before), []);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  const other = [...full, 'Next week?', 'Yes.', 'Same time?', 'Earlier.'];
  for (const answers of [[other], [eight, other], [other, eight]]) {
    writeFileSync(join(root, path), file(...answers));
    const { id } = await x.bring({ root });
    const offered = (await x.list(id)).conversations;
    if (offered?.state === 'open') await x.keepChats(id);
    assert.deepEqual({ offered, rows: history(x) }, { offered: undefined, rows: [] });
  }
});

test('chats.branches: an indexed sibling across a sorted gap outranks a wildcard', async (t) => {
  const before = await importStart(t);
  const dated = (...answers: string[][]) =>
    file(...answers).replace('"Dusk."', '"Dusk.","timestamp":"2026-05-03"');
  const root = oldFolder(t, { [path]: file(full) });
  await bringAgain(before, { root });
  writeFileSync(join(root, path), dated(full, ['Later.'], sibling));
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  await bringAgain(before, { root });
  Object.assign(LIMITS, { chatCount });
  const kept = chatOf(before, 'Dusk.');
  assert.equal(kept, ordinal(before, 2));
  assert.equal(before.count('SELECT count(*) FROM import_items WHERE key = ?', ordinal(before, 1)), 0);
  await eraseNoon(before);
  await before.d.stop();
  const x = await importStart(t, { root: before.d.root });
  writeFileSync(join(root, path), dated([...sibling, 'Which pier?']));
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  await x.keepChats(id);
  assert.deepEqual(
    x.d
      .rows('SELECT text, said_at FROM imported_chats WHERE chat = ? ORDER BY position', kept)
      .map((r) => [r['text'], r['said_at']]),
    [
      [question, Date.parse(time)],
      ['Dusk.', Date.parse('2026-05-03')],
      ['Which pier?', null],
    ],
  );
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
});

for (const indexed of [true, false]) {
  const kind = indexed ? 'an indexed' : 'an unresolved';
  test(`chats.branches: twelve unrelated ids beside ${kind} removal`, async (t) => {
    const x = await importStart(t);
    const root = oldFolder(t, { [path]: file(full) });
    if (indexed) {
      await bringAgain(x, { root });
      await purge(x, 'och:' + chatOf(x, 'Noon.'));
    } else {
      const removed = ordinal(x, 2);
      await replay(x, 'och:' + removed, [removed]);
    }
    const { chatsCounted } = LIMITS;
    t.after(() => void Object.assign(LIMITS, { chatsCounted }));
    // Plenty of room for the file, but only 1,000 probes for legacy keys.
    Object.assign(LIMITS, { chatsCounted: 64_000 });
    const conversations = Array.from({ length: 12 }, (_, id) => ({
      id,
      messages: [{ role: 'user', content: 'Q' }],
    }));
    const other = oldFolder(t, { 'sessions/2026-05-02.json': JSON.stringify({ conversations }) });
    const { id, report } = await x.bring({ root: other });
    const offered = (await x.list(id)).conversations;
    if (indexed) {
      assert.equal(offered?.count, 12);
      await x.keepChats(id);
      assert.equal(history(x).length, 12);
    } else {
      assert.equal(offered, undefined);
      assert.equal(report.items[0]?.reason, 'over_limit');
      assert.match(report.items[0].notes.join(' '), /earlier deletions/);
      assert.deepEqual(history(x), []);
    }
  });
}

test('chats.branches: whole removal remembers a protected length between checkpoints', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(extended) });
  await bringAgain(x, { root });
  await eraseNoon(x);
  writeFileSync(join(root, path), file([...extended, 'Welcome.', 'Tomorrow?', 'Later.']));
  await bringAgain(x, { root });
  await purge(x, 'och:' + chatOf(x, 'Later.'));
  const other = [...extended, 'Goodbye.', 'Next week?', 'Yes.'];
  writeFileSync(join(root, path), file(other, [...full, 'Another day?', 'Yes.', 'Tomorrow?', 'Later.']));
  const { id } = await x.bring({ root });
  assert.equal((await x.list(id)).conversations?.count, 1);
  await x.keepChats(id);
  assert.equal(history(x).length, 8);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Goodbye.'"), 0);
});

test('chats.branches: a recovered position joins the opening index on its first write', async (t) => {
  const x = await importStart(t);
  const key = ordinal(x, 80);
  await replay(x, 'och_01JZ0000000000000000000002', [key], '1-1');
  await bringAgain(x, { root: oldFolder(t, { [path]: file(full) }) });
  assert.equal(chatOf(x, 'North pier.'), key);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
  const { chatsCounted } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatsCounted }));
  Object.assign(LIMITS, { chatsCounted: 64_000 });
  const other = file(['Tomorrow.']).replace('"main"', '"other"');
  await bringAgain(x, { root: oldFolder(t, { [path]: other }) });
  assert.notEqual(chatOf(x, 'Tomorrow.'), key);
});

async function crowdedOpening(t: TestContext): Promise<ImportLab> {
  const x = await importStart(t);
  const answers = Array.from({ length: 9 }, (_, i) => [`Answer ${i}.`]);
  const root = oldFolder(t, { [path]: file(...answers) });
  await bringAgain(x, { root });
  await purge(x, 'och:' + chatOf(x, 'Answer 8.'));
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  // Both files fit. The nine keys for one opening exceed the eight-row lookup limit.
  Object.assign(LIMITS, { chatCount: 2 });
  return x;
}

test('chats.branches: an incomplete opening lookup is explained at count and keep', async (t) => {
  const x = await crowdedOpening(t);
  const crowded = 'sessions/2026-05-10.json';
  const other = oldFolder(t, {
    [crowded]: file(['Later.']),
    'sessions/2026-05-01.json': file(['Tomorrow.']).replace('"main"', '"other"'),
  });
  const count = await x.bring({ root: other });
  assert.equal((await x.list(count.id)).conversations?.count, 1);
  const tap = await x.keepChats(count.id);
  for (const { report } of [count, tap]) {
    const item = report.items.find((i) => i.source === crowded);
    assert.ok(item);
    assert.match(item.notes.join(' '), /earlier deletions/);
    assert.equal(report.chats?.leftOut, 1);
  }
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Later.'"), 0);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Tomorrow.'"), 1);
  assert.equal(tap.report.partial, true);
  const line = (await x.list(count.id)).conversations;
  assert.deepEqual([line?.state, line?.pickAgain, line?.leftOut], ['failed', true, 1]);
});

for (const change of ['added', 'replaced', 'missing']) {
  test(`chats.branches: lookup limit after the count with a file ${change}`, async (t) => {
    const x = await crowdedOpening(t);
    const safe = 'sessions/safe.json';
    const text = file(['Tomorrow.']).replace('"main"', '"other"');
    const root = oldFolder(t, { [safe]: text });
    const count = await x.bring({ root });
    assert.equal((await x.list(count.id)).conversations?.count, 1);
    assert.equal(count.report.chats?.leftOut, 0);
    const crowded = change === 'replaced' ? safe : path;
    if (change === 'missing') rmSync(join(root, safe));
    writeFileSync(join(root, crowded), file(['Later.']));
    const { report } = await x.keepChats(count.id);
    const item = report.items.find((i) => i.source === crowded);
    assert.equal(item?.reason, 'over_limit');
    assert.match(item.notes.join(' '), /earlier deletions/);
    assert.equal(report.partial, true);
    assert.equal(report.chats?.leftOut, 1);
    assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Later.'"), 0);
    const kept = change === 'added' ? 1 : 0;
    assert.equal(report.chats?.kept, kept);
    assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Tomorrow.'"), kept);
    const line = (await x.list(count.id)).conversations;
    const fresh = change === 'added' ? true : undefined;
    assert.equal(report.chats?.needsFolder, fresh);
    assert.deepEqual([line?.state, line?.pickAgain, line?.leftOut], ['failed', fresh, 1]);
    if (!fresh) {
      writeFileSync(join(root, safe), text);
      const retry = await x.keepChats(count.id);
      assert.equal(retry.report.chats?.kept, 1);
      assert.equal(retry.report.chats?.needsFolder, change === 'missing' ? true : undefined);
    }
  });
}

test('chats.branches: a verified continuation leaves a restored position for its original after restart', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(sibling) });
  await bringAgain(before, { root });
  const kept = ordinal(before, 0);
  const removed = ordinal(before, 2);
  assert.equal(chatOf(before, 'Dusk.'), kept);
  await replay(before, 'och_01JZ0000000000000000000002', [removed], '1-1');
  writeFileSync(join(root, path), file([...sibling, 'And tomorrow?']));
  await bringAgain(before, { root });
  const continuation = chatOf(before, 'And tomorrow?');
  await before.d.stop();

  const x = await importStart(t, { root: before.d.root });
  writeFileSync(join(root, path), file(full));
  await bringAgain(x, { root });
  assert.deepEqual(
    [continuation, x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'")],
    [kept, 0],
  );
  assert.equal(chatOf(x, 'Which pier?'), removed);
  assert.equal(chatOf(x, 'North pier.'), removed);
  assert.equal(x.count('SELECT count(*) FROM imported_chats WHERE chat = ?', ordinal(x, 1)), 0);
  assert.equal(history(x).length, 6);
});

test('chats.branches: a divergent continuation leaves the restored key for its original', async (t) => {
  const before = await importStart(t);
  const root = oldFolder(t, { [path]: file(sibling) });
  await bringAgain(before, { root });
  const kept = ordinal(before, 0);
  const removed = ordinal(before, 2);
  assert.equal(chatOf(before, 'Dusk.'), kept);
  await replay(before, 'och_01JZ0000000000000000000002', [removed], '1-1');
  writeFileSync(join(root, path), file([...sibling, 'And tomorrow?']));
  await bringAgain(before, { root });
  assert.equal(chatOf(before, 'And tomorrow?'), kept);
  const saved = history(before);
  await before.d.stop();

  const x = await importStart(t, { root: before.d.root });
  writeFileSync(join(root, path), file([...sibling, 'Which harbour?']));
  await bringAgain(x, { root });
  const after = history(x);
  writeFileSync(join(root, path), file(full));
  await bringAgain(x, { root });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Noon.'"), 0);
  assert.deepEqual(after, saved);
  assert.equal(chatOf(x, 'Which pier?'), removed);
  assert.equal(chatOf(x, 'North pier.'), removed);
  assert.equal(x.count('SELECT count(*) FROM imported_chats WHERE chat = ?', ordinal(x, 1)), 0);
  assert.equal(history(x).length, 6);
});

for (const [whole, byTap] of [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
]) {
  const part = whole ? 'all' : 'part';
  const by = byTap ? 'tap' : 'key';
  test(`chats.branches: two restored positions leave ${part} of a file unresolved after purge by ${by}`, async (t) => {
    const x = await importStart(t);
    await x.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    await replay(x, 'och_01JZ0000000000000000000002', [ordinal(x, 0), ordinal(x, 2)], '1-1');
    const safe = ['Tomorrow.'];
    const root = oldFolder(
      t,
      whole
        ? { [path]: file(full), 'sessions/safe.json': file(safe).replace('"main"', '"other"') }
        : { [path]: file(safe, full).replace('"main"', '"other"') },
    );
    const count = await x.bring({ root });
    assert.equal((await x.list(count.id)).conversations?.count, 1);
    const tap = await x.keepChats(count.id);
    for (const { report } of [count, tap]) {
      const item = report.items.find((i) => i.source === path);
      assert.ok(item);
      assert.equal(report.chats?.leftOut, 1);
      assert.match(item.notes.join(' '), /earlier deletions/);
      assert.doesNotMatch(item.notes.join(' '), /room|older/);
    }
    assert.equal(tap.report.partial, true);
    assert.equal(history(x).length, 2);
    if (whole) assert.ok(isKept(x, 'safe.json').length > 0);
    await purge(x, byTap ? tap.id : 'och:' + chatOf(x, 'Tomorrow.'));
    assert.deepEqual(history(x), []);
    for (const id of byTap ? [count.id] : [count.id, tap.id]) {
      const { report } = await ended(x.d, id);
      assert.equal(report.chats?.leftOut, 1);
      assert.ok(report.items.some((i) => i.source === path));
      assert.doesNotMatch(JSON.stringify(report), /safe\.json|Tomorrow\.|"other"/);
    }
    if (byTap) assert.deepEqual((await ended(x.d, tap.id)).report, {});
    if (whole) assert.deepEqual(isKept(x, 'safe.json'), []);
  });
}

for (const evidence of ['count', 'note', 'both']) {
  test(`chats.remember: earlier unresolved file after restart and tap purge with ${evidence}`, async (t) => {
    const before = await importStart(t);
    await before.d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    await replay(before, 'och_01JZ0000000000000000000002', [ordinal(before, 0), ordinal(before, 2)], '1-1');
    const safe = 'sessions/safe.json';
    const files = { [path]: file(full), [safe]: file(['Tomorrow.']).replace('"main"', '"other"') };
    const input =
      evidence === 'note' ? { archive: await before.upload(oldZip(files)) } : { root: oldFolder(t, files) };
    const { id } = await before.bring(input);
    const tap = await before.keepChats(id);
    assert.equal(tap.report.chats?.kept, 1);
    const blobs = before.count('SELECT count(source_blob) FROM imports WHERE id = ?', id);
    assert.equal(blobs, evidence === 'note' ? 0 : 1);
    before.d.store.tx((tx) => {
      const row = tx.prepare('SELECT report FROM imports WHERE id = ?').get([id]);
      const report = JSON.parse(String(row?.['report'])) as ImportReport;
      const unresolved = report.items.find((item) => item.source === path);
      const kept = report.items.find((item) => item.source === safe);
      assert.ok(unresolved && kept);
      assert.equal(unresolved.reason, 'not_converted');
      assert.match(unresolved.notes.join(' '), /earlier deletions/);
      // The earlier writer marked this file as 'many'. Exercise each surviving proof separately.
      unresolved.talks = 'many';
      if (evidence === 'count') unresolved.notes = [];
      // Neither a shared total nor 'many' proves an omission in the other file.
      if (evidence !== 'both') kept.talks = 'many';
      tx.prepare('UPDATE imports SET report = ? WHERE id = ?').run([JSON.stringify(report), id]);
    });
    await before.d.stop();

    const x = await importStart(t, { root: before.d.root });
    await purge(x, tap.id);
    assert.deepEqual(history(x), []);
    assert.deepEqual((await ended(x.d, tap.id)).report, {});
    const { report } = await ended(x.d, id);
    assert.equal(report.chats?.leftOut, 1);
    assert.ok(
      report.items.some((item) => item.source === path),
      'keep the unresolved file name',
    );
    assert.deepEqual(isKept(x, 'safe.json'), []);
    assert.doesNotMatch(JSON.stringify(report), /Tomorrow\.|"other"/);
  });
}

test('chats.remember: only a missing counted file can come with another tap', async (t) => {
  const x = await importStart(t);
  await replay(x, 'och_01JZ0000000000000000000002', [ordinal(x, 0), ordinal(x, 2)], '1-1');
  const safe = 'sessions/safe.json';
  const text = file(['Tomorrow.']).replace('"main"', '"other"');
  const root = oldFolder(t, { [path]: file(full), [safe]: text });
  const { id } = await x.bring({ root });
  rmSync(join(root, safe));
  const first = await x.keepChats(id);
  assert.equal(first.report.partial, true);
  assert.equal(first.report.chats?.needsFolder, undefined);
  const retry = (await x.list(id)).conversations;
  assert.deepEqual([retry?.state, retry?.pickAgain], ['failed', undefined]);

  writeFileSync(join(root, safe), text);
  const next = await x.keepChats(id);
  assert.equal(history(x).length, 2);
  assert.ok(chatOf(x, 'Tomorrow.'));
  assert.equal(next.report.chats?.needsFolder, true);
  const line = (await x.list(id)).conversations;
  assert.deepEqual([line?.state, line?.pickAgain, line?.leftOut], ['failed', true, 1]);
  assert.equal(line?.importId, next.id);
});

test('chats.remember: removing a name preserves why other conversations stayed out', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(sibling) });
  await bringAgain(x, { root });
  const key = chatOf(x, 'Dusk.');
  const chat = { key, count: 2, digest: 'known', name: 'At the pier' };
  const counted = new Map<string, SeenFile>([
    [path, { chats: [chat], beyond: 2, omitted: 1 }],
    ['sessions/more.json', { chats: [], beyond: 3, unchecked: true }],
  ]);
  await purge(x, 'och:' + key);
  const saved = x.d.store.readTx((r) => asCounted(withoutGone(r, counted)));
  const now = countedIn(saved);
  assert.deepEqual(now?.get(path), { chats: [{ ...chat, name: '' }], beyond: 2, omitted: 1 });
  assert.deepEqual(now?.get('sessions/more.json'), counted.get('sessions/more.json'));
});

for (const change of ['missing', 'empty', 'different']) {
  test(`chats.remember: earlier deletions are still explained when the file is ${change}`, async (t) => {
    const x = await importStart(t);
    await replay(x, 'och_01JZ0000000000000000000002', [ordinal(x, 0), ordinal(x, 2)], '1-1');
    const safe = file(['Tomorrow.']).replace('"main"', '"other"');
    const root = oldFolder(
      t,
      change === 'missing'
        ? { [path]: file(full), 'sessions/safe.json': safe }
        : { [path]: file(['Tomorrow.'], full).replace('"main"', '"other"') },
    );
    const count = await x.bring({ root });
    assert.equal(count.report.chats?.leftOut, 1);
    assert.equal((await x.list(count.id)).conversations?.count, 1);
    if (change === 'missing') rmSync(join(root, path));
    else writeFileSync(join(root, path), change === 'empty' ? '' : '{"theme":"teal"}');
    const { report } = await x.keepChats(count.id);
    assert.equal(report.chats?.leftOut, 1);
    assert.equal(report.partial, true);
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.match(item.notes.join(' '), /one conversation because .*earlier deletions/);
    assert.equal(history(x).length, change === 'missing' ? 2 : 0);
    assert.equal((await x.list(count.id)).conversations?.pickAgain, change === 'missing' ? true : undefined);
  });
}

test('chats.branches: exhausted prefix checks explain the missing branch at count and keep', async (t) => {
  const x = await importStart(t);
  const answers = Array.from({ length: 24 }, (_, i) => [`Answer ${i}.`, ...Array<string>(24).fill('More.')]);
  const root = oldFolder(t, { [path]: file(...answers) });
  await bringAgain(x, { root });
  await purge(x, 'och:' + chatOf(x, 'Answer 23.'));
  const pending = ['Later.', ...Array<string>(22).fill('Still later.')];
  writeFileSync(join(root, path), file(['Tomorrow.'], pending).replace('"main"', '"other"'));
  const count = await x.bring({ root });
  assert.equal((await x.list(count.id)).conversations?.count, 1);
  const tap = await x.keepChats(count.id);
  for (const { report } of [count, tap]) {
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.equal(report.chats?.leftOut, 1);
    assert.match(item.notes.join(' '), /earlier deletions/);
    assert.doesNotMatch(item.notes.join(' '), /room|older/);
  }
  assert.equal(tap.report.partial, true);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Later.'"), 0);
  assert.ok(chatOf(x, 'Tomorrow.'));
});

test('chats.branches: the tap remembers both an unresolved branch and an older one without room', async (t) => {
  const x = await importStart(t);
  await replay(x, 'och_01JZ0000000000000000000002', [ordinal(x, 0), ordinal(x, 2)], '1-1');
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  const safe = (extra: string[][]) =>
    file(['Tomorrow.'], ['Later.'], ...extra)
      .replace('"main"', '"first"')
      .replace('"main"', '"second"');
  const root = oldFolder(t, { [path]: safe([full]) });
  const count = await x.bring({ root });
  assert.equal((await x.list(count.id)).conversations?.count, 1);
  // The omitted branch is absent at the tap. Only the saved count can explain it.
  writeFileSync(join(root, path), safe([]));
  const tap = await x.keepChats(count.id);
  for (const { report } of [count, tap]) {
    const item = report.items.find((i) => i.source === path);
    assert.ok(item);
    assert.equal(report.chats?.leftOut, 2);
    assert.match(item.notes.join(' '), /one conversation because .*earlier deletions/);
    assert.match(item.notes.join(' '), /1 older had no room/);
  }
  assert.equal(tap.report.partial, true);
  assert.equal(history(x).length, 2);
  assert.ok(chatOf(x, 'Tomorrow.'));
});

test('chats.branches: a retained ending before a restored blank cannot resolve the continuation', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [path]: file(sibling) });
  await bringAgain(x, { root });
  const kept = history(x);
  const removed = ordinal(x, 2);
  await replay(x, 'och_01JZ0000000000000000000002', [removed], '2-2');
  writeFileSync(join(root, path), file([...sibling, 'And tomorrow?']));
  await bringAgain(x, { root });
  const after = history(x);
  writeFileSync(join(root, path), file(full));
  await bringAgain(x, { root });
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Which pier?'"), 0);
  assert.deepEqual(after, kept);
  assert.equal(chatOf(x, 'North pier.'), removed);
});
