import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { namesByKey } from '../../src/bots/import/chats/begins.ts';
import { countedIn } from '../../src/bots/import/chats/counted.ts';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { handedIn } from '../../src/bots/import/handed.ts';
import { LIMITS } from '../../src/bots/import/sorting.ts';
import type { PurgeEntry } from '../../src/ports.ts';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import {
  type ImportLab,
  breaksAt,
  bringAgain,
  conflict,
  ended,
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
const originalFile = file(conversation('main', 'Answer 0.'));

function answer(x: ImportLab, n: number): string {
  const rows = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', `Answer ${n}.`);
  assert.equal(rows.length, 1);
  return 'och:' + String(rows[0]?.['chat']);
}

for (const [why, name, data] of [
  ['sensitive_path', 'sessions/token-refresh.json', originalFile],
  ['binary', other, Buffer.concat([Buffer.from(originalFile), Buffer.of(0)])],
  ['invalid UTF-8', other, Buffer.concat([Buffer.from(originalFile), Buffer.of(255)])],
] as const) {
  test(`chats.archives: a conversation skipped for ${why} leaves with the original`, async (t) => {
    const x = await importStart(t);
    await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
    const archive = await x.upload(oldZip({ [path]: file(safe), [name]: data }));
    const { id, report } = await x.bring({ archive });
    const item = report.items.find((i) => i.kind === 'conversation' && i.outcome === 'skipped');
    assert.equal(item?.reason, why === 'invalid UTF-8' ? 'binary' : why);
    assert.equal((await x.list(id)).conversations?.count, 1);
    await purge(x, answer(x, 0));
    assert.deepEqual(hasArchive(x, archive), [0, false]);
    assert.equal((await x.list(id)).conversations?.pickAgain, true);
    await assert.rejects(x.keepChats(id), conflict('folder_gone'));
  });
}

test('chats.archives: an incomplete count shares bytes with a retry in another space', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  const zip = oldZip({ [path]: file(safe), [other]: file(conversation('third', 'May.')) });
  const archive = await x.upload(zip);
  const first = await x.bring({ archive });
  const second = await x.bring({ archive });
  const personal = await x.bring({ archive, space: 'personal' });
  assert.equal(first.report.bySkip.over_limit, 1);
  await purge(x, answer(x, 0));
  for (const { id } of [first, second]) {
    assert.equal((await x.list(id)).conversations?.pickAgain, true);
    await assert.rejects(x.keepChats(id), conflict('folder_gone'));
  }
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await x.d.stop();
  const y = await importStart(t, { root: x.d.root });
  assert.equal((await y.list(personal.id)).conversations?.pickAgain, undefined);
  assert.equal((await y.keepChats(personal.id)).report.chats?.kept, 1);
  assert.deepEqual(hasArchive(y, archive), [0, false]);
});

test('chats.archives: a restart cannot reopen a pending read from the other space', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const archive = await x.upload(oldZip({ [path]: file(safe) }));
  const personal = await x.bring({ archive, space: 'personal' });
  // Stop the reader between handing over the archive and counting it.
  await x.d.host.port('importers').close();
  const { importId: id } = await x.d.phone.change('POST', '/imports', {
    kind: 'folder',
    input: { archive, space: 'work' },
  });
  assert.ok(typeof id === 'string');
  assert.equal(x.count("SELECT count(*) FROM imports WHERE id = ? AND state = 'reading'", id), 1);
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await x.d.stop();
  const y = await importStart(t, { root: x.d.root });
  assert.equal((await ended(y.d, id)).state, 'failed');
  assert.equal(y.count('SELECT count(*) FROM imports WHERE id = ? AND source_blob IS NOT NULL', id), 0);
  assert.equal((await y.keepChats(personal.id)).report.chats?.kept, 1);
  assert.deepEqual(hasArchive(y, archive), [0, false]);
});

test('chats.archives: a known transcript retires every list for the same upload', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const archive = await x.upload(oldZip({ [path]: originalFile, [other]: file(safe) }));
  const work = await x.bring({ archive });
  const personal = await x.bring({ archive, space: 'personal' });
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  for (const { id } of [work, personal]) await assert.rejects(x.keepChats(id), conflict('folder_gone'));
});

test('chats.archives: a completed dry run identifies only the matching shared upload', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const archive = await x.upload(oldZip({ [path]: originalFile, [other]: file(safe) }));
  const personal = await x.bring({ archive, space: 'personal' });
  const dry = await x.bring({ archive, dryRun: true });
  assert.equal(dry.state, 'ready');
  const retained = 'SELECT count(*) FROM imports WHERE id = ? AND archive = ? AND source_blob IS NULL';
  assert.equal(x.count(retained, dry.id, archive), 1);
  const separate = await x.upload(oldZip({ [other]: file(safe) }));
  const waiting = await x.bring({ archive: separate, space: 'personal' });
  await x.bring({ archive: separate, dryRun: true });

  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal((await x.list(personal.id)).conversations?.pickAgain, true);
  await assert.rejects(x.keepChats(personal.id), conflict('folder_gone'));
  assert.deepEqual(hasArchive(x, separate), [1, true]);
  await x.d.stop();
  const y = await importStart(t, { root: x.d.root });
  assert.deepEqual(hasArchive(y, archive), [0, false]);
  await assert.rejects(y.keepChats(personal.id), conflict('folder_gone'));
  assert.equal((await y.keepChats(waiting.id)).report.chats?.kept, 1);
});

test('chats.archives: a preview with nothing new reports omissions without offering a keep', async (t) => {
  const x = await importStart(t);
  const main = conversation('main', 'Answer 0.');
  await bringAgain(x, { root: oldFolder(t, { [path]: file(main) }) });
  const { chatCount } = LIMITS;
  t.after(() => void Object.assign(LIMITS, { chatCount }));
  Object.assign(LIMITS, { chatCount: 1 });
  const archive = await x.upload(oldZip({ [path]: file(main, safe) }));
  const dry = await x.bring({ archive, dryRun: true });
  assert.deepEqual([dry.report.chats?.count, dry.report.chats?.leftOut], [0, 1]);
  assert.equal((await x.list(dry.id)).conversations?.pickAgain, true);
  await assert.rejects(x.keepChats(dry.id), conflict('folder_gone'));
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Tomorrow.'"), 0);
});

for (const { scenario, limited, dryRun, expires } of [
  { scenario: 'an unrelated purge', limited: false, dryRun: true, expires: false },
  { scenario: 'a file over the count limit', limited: true, dryRun: true, expires: false },
  { scenario: 'expiry after a personal re-upload', limited: false, dryRun: true, expires: true },
  { scenario: 'an ordinary count with no new conversations', limited: true, dryRun: false, expires: false },
] as const) {
  test(`chats.archives: preview membership survives ${scenario}`, async (t) => {
    const x = await importStart(t);
    const main = conversation('main', 'Answer 0.');
    const second = conversation('second', 'Answer 1.');
    await bringAgain(x, { root: oldFolder(t, { [path]: file(main), [other]: file(second) }) });
    if (limited) {
      const { chatCount } = LIMITS;
      t.after(() => void Object.assign(LIMITS, { chatCount }));
      Object.assign(LIMITS, { chatCount: 1 });
    }
    const zip = oldZip({ [path]: limited ? file(main, safe) : file(main) });
    const archive = await x.upload(zip);
    const preview = expires ? await x.bring({ archive, dryRun }) : undefined;
    if (expires) {
      x.d.later(SWEEP_AGE_MS / 2);
      assert.equal(await x.upload(zip), archive);
    }
    const personal = await x.bring({ archive, space: 'personal' });
    const separate = await x.upload(oldZip({ [other]: file(conversation('control', 'Noon.')) }));
    const waiting = await x.bring({ archive: separate, space: 'personal' });
    const work = preview ?? (await x.bring({ archive, dryRun }));
    assert.equal(work.state, 'ready');
    assert.equal(x.count('SELECT count(*) FROM imports WHERE id = ? AND source_blob IS NULL', work.id), 1);
    const clockOff = expires ? SWEEP_AGE_MS + 1_000 : 0;
    if (limited) {
      assert.equal(personal.report.chats?.leftOut, 1);
      if (!dryRun) assert.equal((await x.list(work.id)).conversations, undefined);
    } else if (expires) {
      x.d.later(clockOff - SWEEP_AGE_MS / 2);
      x.d.host.port('importers').tidy('folder');
      await x.d.host.port('blobs').sweep(SWEEP_AGE_MS);
    } else await purge(x, answer(x, 1));
    const closed = 'SELECT count(*) FROM imports WHERE id = ? AND archive IS NULL AND source_blob IS NULL';
    if (!limited || !dryRun) assert.equal(x.count(closed, work.id), 1);
    assert.deepEqual(hasArchive(x, archive), [1, true]);
    await x.d.stop();

    const y = await importStart(t, { root: x.d.root, clockOff });
    if (!limited || !dryRun) assert.equal(y.count(closed, work.id), 1);
    assert.equal((await y.list(personal.id)).conversations?.pickAgain, undefined);
    await purge(y, answer(y, 0));
    const check = async (lab: ImportLab): Promise<void> => {
      assert.deepEqual(hasArchive(lab, archive), [0, false]);
      assert.equal(lab.count("SELECT count(*) FROM imported_chats WHERE text = 'Answer 0.'"), 0);
      if (limited) {
        const { report } = await ended(lab.d, work.id);
        assert.equal(report.items[0]?.source, path, 'the older conversation still needs its file name');
        const size = "SELECT json_array_length(report, '$.items[0].talks') FROM imports WHERE id = ?";
        assert.equal(lab.count(size, work.id), 2, 'one verified conversation and one unresolved tail');
      }
      assert.equal((await lab.list(personal.id)).conversations?.pickAgain, true);
      await assert.rejects(lab.keepChats(personal.id), conflict('folder_gone'));
      assert.deepEqual(hasArchive(lab, separate), [1, true]);
      assert.equal((await lab.list(waiting.id)).conversations?.pickAgain, undefined);
    };
    await check(y);
    await y.d.stop();
    const z = await importStart(t, { root: x.d.root, clockOff });
    await check(z);
    assert.equal((await z.keepChats(waiting.id)).report.chats?.kept, 1);
    const kept = "SELECT count(*) FROM imported_chats WHERE space = 'personal' AND text = 'Noon.'";
    assert.equal(z.count(kept), 1);
  });
}

async function reuploadPreview(t: TestContext) {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const zip = oldZip({ [path]: originalFile, [other]: file(safe) });
  const archive = await x.upload(zip);
  const preview = await x.bring({ archive, dryRun: true });
  assert.equal(preview.state, 'ready');
  x.d.later(SWEEP_AGE_MS / 2);
  assert.equal(await x.upload(zip), archive);
  return { x, archive, preview };
}

test('chats.archives: delayed tidy after both deadlines keeps purge targeted before sweep', async (t) => {
  const { x, archive, preview } = await reuploadPreview(t);
  x.d.later(SWEEP_AGE_MS + 1_000);
  x.d.host.port('importers').tidy('folder');
  const closed = 'SELECT count(*) FROM imports WHERE id = ? AND archive IS NULL AND source_blob IS NULL';
  assert.equal(x.count(closed, preview.id), 1);
  await assert.rejects(x.keepChats(preview.id), conflict('folder_gone'));

  const receipt = "SELECT count(*) FROM meta WHERE key GLOB 'blob_upload:*:' || ?";
  assert.equal(x.count(receipt, archive), 1);
  const separate = await x.upload(oldZip({ [other]: file(safe) }));
  assert.equal(x.count(receipt, archive), 0);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE archive = ?', archive), 0);
  assert.equal(x.count('SELECT count(*) FROM blobs WHERE sha256 = ? AND refs = 0', archive), 1);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false], 'purge before the daily sweep');
  assert.deepEqual(hasArchive(x, separate), [1, true]);
});

async function refreshedUpload(t: TestContext) {
  const { x, archive, preview } = await reuploadPreview(t);
  x.d.later(SWEEP_AGE_MS / 2 + 1_000);
  x.d.host.port('importers').tidy('folder');
  await x.d.host.port('blobs').sweep(SWEEP_AGE_MS);

  const closed = 'SELECT count(*) FROM imports WHERE id = ? AND archive IS NULL AND source_blob IS NULL';
  assert.equal(x.count(closed, preview.id), 1);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE archive = ?', archive), 0);
  assert.equal((await x.d.phone.raw('GET', `/blobs/${archive}`)).status, 200);
  await assert.rejects(x.keepChats(preview.id), conflict('folder_gone'));
  return { x, archive, preview, closed };
}

test('chats.archives: an expired preview identifies a refreshed upload after receipt expiry', async (t) => {
  const { x, archive, preview } = await refreshedUpload(t);
  const receipt = "SELECT count(*) FROM meta WHERE key GLOB 'blob_upload:*:' || ?";
  assert.equal(x.count(receipt, archive), 1);
  x.d.later(SWEEP_AGE_MS / 2);
  // Another upload forgets old receipts before the next sweep of the files.
  const separate = await x.upload(oldZip({ [other]: file(safe) }));
  assert.equal(x.count(receipt, archive), 0);
  const marked = "SELECT count(*) FROM imports WHERE id = ? AND known_by ->> '$.root' IS NOT NULL";
  assert.equal(x.count(marked, preview.id), 1);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false], 'purge after receipt expiry');
  assert.deepEqual(hasArchive(x, separate), [1, true]);
  const control = await x.bring({ archive: separate, space: 'personal' });
  assert.equal((await x.keepChats(control.id)).report.chats?.kept, 1);
});

for (const personal of [true, false]) {
  const when = personal ? 'after a later personal count' : 'before another count';
  test(`chats.archives: an expired preview identifies a refreshed upload ${when}`, async (t) => {
    const { x, archive, preview, closed } = await refreshedUpload(t);
    const later = personal ? await x.bring({ archive, space: 'personal' }) : undefined;
    const separate = await x.upload(oldZip({ [other]: file(safe) }));
    const control = await x.bring({ archive: separate, space: 'personal' });
    await x.d.stop();

    const y = await importStart(t, { root: x.d.root, clockOff: SWEEP_AGE_MS + 1_000 });
    assert.equal(y.count(closed, preview.id), 1);
    assert.deepEqual(hasArchive(y, archive), [1, true]);
    if (later) assert.equal((await y.list(later.id)).conversations?.count, 2);
    await purge(y, answer(y, 0));
    assert.deepEqual(hasArchive(y, archive), [0, false]);
    assert.equal(y.count("SELECT count(*) FROM imported_chats WHERE text = 'Answer 0.'"), 0);
    if (later) {
      assert.equal((await y.list(later.id)).conversations?.pickAgain, true);
      await assert.rejects(y.keepChats(later.id), conflict('folder_gone'));
    }
    assert.deepEqual(hasArchive(y, separate), [1, true]);
    assert.equal((await y.keepChats(control.id)).report.chats?.kept, 1);
  });
}

async function replay(
  x: ImportLab,
  ref: string,
  keys: string[],
  span: string,
  earlier?: string,
): Promise<void> {
  const line: PurgeEntry = {
    v: 1,
    kind: 'purge',
    tombstoneId: earlier === undefined ? 'tmb_01JZ0000000000000000000001' : 'tmb_01JZ0000000000000000000003',
    at: x.d.host.clock.now(),
    refs: earlier === undefined ? [ref] : [ref, earlier],
    digests: [`imported_chats:${keys.sort().join('')}:${span}`],
    gitObjects: [],
    keepOldSets: false,
  };
  await x.d.host.port('revocationLedger').append(line);
  await x.d.host.port('purger').reapply(line);
}

function recordedNames(x: ImportLab, ...answers: number[]): string[] {
  const keys = answers.map((n) => shortOf(answer(x, n).slice(4)));
  const names = x.d.store.readTx((r) => [...namesByKey(r, keys)].flat(2));
  assert.ok(names.length > keys.length);
  return names;
}

test('chats.archives: replay of a missing message keeps opening aliases in the known space', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const zip = oldZip({ [path]: file(safe), 'sessions/token-refresh.json': file(safe) });
  const archive = await x.upload(zip);
  const work = await x.bring({ archive });
  const personal = await x.bring({ archive, space: 'personal' });
  assert.equal(personal.report.bySkip.sensitive_path, 1);
  await replay(x, 'och_01JZ0000000000000000000002', recordedNames(x, 0), '1-1');
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Answer 0.'"), 0);
  assert.equal((await x.list(work.id)).conversations?.pickAgain, true);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  assert.equal((await x.keepChats(personal.id)).report.chats?.kept, 1);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
});

test('chats.archives: a restored key with no known space retires incomplete counts in both', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip({ [path]: file(safe), 'sessions/token-refresh.json': originalFile }));
  const work = await x.bring({ archive });
  const personal = await x.bring({ archive, space: 'personal' });
  assert.equal(personal.report.bySkip.sensitive_path, 1);
  await replay(x, 'och_01JZ0000000000000000000002', ['a'.repeat(24)], '0-');
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  for (const { id } of [work, personal]) await assert.rejects(x.keepChats(id), conflict('folder_gone'));
});

test('chats.archives: a restored personal key matches an upload with only work rows left', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const archive = await x.upload(oldZip({ [path]: file(safe) }));
  const personal = await x.bring({ archive, space: 'personal' });
  const [row] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', personal.id);
  const handed = handedIn(x.d.host.port('blobs'), String(row?.['source_blob']));
  const key = countedIn(handed?.more ?? {})?.get(path)?.chats[0]?.key;
  assert.ok(key);
  await replay(x, 'och_01JZ0000000000000000000002', [shortOf(answer(x, 0).slice(4)), shortOf(key)], '0-');
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  await assert.rejects(x.keepChats(personal.id), conflict('folder_gone'));
});

test('chats.archives: replay of a partly restored import finds the other transcript by key', async (t) => {
  const x = await importStart(t);
  const first = await x.bring({ root: oldFolder(t, { [path]: originalFile }) });
  const by = await x.keepChats(first.id);
  const second = file(conversation('second', 'Answer 1.'));
  await bringAgain(x, { root: oldFolder(t, { [path]: second }) });
  const archive = await x.upload(oldZip({ [path]: second, [other]: file(safe) }));
  const waiting = await x.bring({ archive });
  assert.equal((await x.list(waiting.id)).conversations?.count, 1);
  // The ledger saw both conversations under the first import. The restored rows have two owners.
  await replay(x, by.id, recordedNames(x, 0, 1), '0-');
  assert.equal(x.count('SELECT count(*) FROM imported_chats'), 0);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal((await x.list(waiting.id)).conversations?.pickAgain, true);
  await assert.rejects(x.keepChats(waiting.id), conflict('folder_gone'));
});

test('chats.archives: replay uses only the current tombstone when two share a missing ref', async (t) => {
  const x = await importStart(t);
  const second = file(conversation('second', 'Answer 1.'));
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile, [other]: second }) });
  const first = shortOf(answer(x, 0).slice(4));
  const next = shortOf(answer(x, 1).slice(4));
  const [row] = x.d.rows("SELECT id FROM imported_chats WHERE text = 'Answer 1.'");
  assert.ok(row);
  const missing = 'och_01JZ0000000000000000000002';
  await replay(x, missing, [first, next], '1-1', String(row['id']));
  x.d.later(1_000);
  const archive = await x.upload(oldZip({ [path]: second, [other]: file(safe) }));
  const waiting = await x.bring({ archive });
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await replay(x, missing, [first], '1-1');
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  assert.equal((await x.keepChats(waiting.id)).report.chats?.kept, 1);
});

test('chats.archives: a settled import still identifies its upload while another space waits', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip({ [path]: originalFile }));
  const work = await x.bring({ archive });
  const personal = await x.bring({ archive, space: 'personal' });
  assert.equal((await x.keepChats(work.id)).report.chats?.kept, 1);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE source_blob IS NOT NULL'), 1);
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await x.d.stop();
  const y = await importStart(t, { root: x.d.root });
  assert.equal((await y.list(personal.id)).conversations?.pickAgain, undefined);
  await purge(y, answer(y, 0));
  assert.deepEqual(hasArchive(y, archive), [0, false]);
  assert.equal((await y.list(personal.id)).conversations?.pickAgain, true);
  await assert.rejects(y.keepChats(personal.id), conflict('folder_gone'));
});

test('chats.archives: settled counts identify an earlier conversation in a shared upload', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const archive = await x.upload(oldZip({ [path]: originalFile, [other]: file(safe) }));
  const personal = await x.bring({ archive, space: 'personal' });
  const work = await x.bring({ archive });
  assert.equal((await x.keepChats(work.id)).report.chats?.kept, 1);
  await purge(x, answer(x, 0));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  await assert.rejects(x.keepChats(personal.id), conflict('folder_gone'));
});

test('chats.archives: settled facts identify only the original upload of an assistant', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip({ 'MEMORY.md': '- The gate sticks.\n', [path]: originalFile }));
  const personal = await x.bring({ archive, space: 'personal' });
  const work = await x.bring({ archive });
  const [fact] = (await x.list(work.id)).known;
  assert.ok(fact);
  await x.keepChats(work.id, [fact.proposalId]);
  const [row] = x.d.rows("SELECT id FROM facts WHERE origin = 'imported'");
  assert.ok(row);
  const later = await x.upload(oldZip({ [path]: originalFile, [other]: file(safe) }));
  const waiting = await x.bring({ archive: later });
  await purge(x, String(row['id']));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  await assert.rejects(x.keepChats(personal.id), conflict('folder_gone'));
  assert.equal((await x.keepChats(waiting.id)).report.chats?.kept, 1);
});

test('chats.archives: replay finds a transcript under a different message id', async (t) => {
  const x = await importStart(t);
  await bringAgain(x, { root: oldFolder(t, { [path]: originalFile }) });
  const key = shortOf(answer(x, 0).slice(4));
  const archive = await x.upload(oldZip({ [path]: originalFile, [other]: file(safe) }));
  const { id } = await x.bring({ archive });
  await replay(x, 'och_01JZ0000000000000000000002', [key], '1-1');
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text = 'Answer 0.'"), 0);
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  await assert.rejects(x.keepChats(id), conflict('folder_gone'));
});

test('chats.archives: startup settles only the partial confirmation needing a new folder', async (t) => {
  const x = await importStart(t);
  const archive = await x.upload(oldZip({ [path]: file(safe) }));
  const retry = await x.upload(oldZip({ [other]: originalFile }));
  const waiting = await x.bring({ archive });
  const otherList = await x.bring({ archive: retry });
  const [input] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', waiting.id);
  for (const { id } of [otherList, waiting]) {
    breaksAt(t, x, 0);
    const cut = await x.keepChats(id);
    t.mock.restoreAll();
    assert.equal(cut.report.partial, true);
    assert.equal(cut.report.chats?.needsFolder, undefined);
    if (id === waiting.id) {
      // The earlier version left the count and archive on the list even after this result.
      x.d.store.tx((tx) =>
        tx
          .prepare(
            "UPDATE imports SET report = json_set(report, '$.chats.needsFolder', json('true')) WHERE id = ?",
          )
          .run([cut.id]),
      );
    }
  }
  assert.deepEqual(hasArchive(x, archive), [1, true]);
  await x.d.stop();
  const y = await importStart(t, { root: x.d.root });
  assert.deepEqual(hasArchive(y, archive), [0, false]);
  assert.deepEqual(hasArchive(y, String(input?.['source_blob'])), [0, false]);
  assert.equal((await y.list(waiting.id)).conversations?.pickAgain, true);
  await assert.rejects(y.keepChats(waiting.id), conflict('folder_gone'));
  assert.deepEqual(hasArchive(y, retry), [1, true]);
  assert.equal((await y.list(otherList.id)).conversations?.pickAgain, undefined);
  assert.equal((await y.keepChats(otherList.id)).report.chats?.kept, 1);
  assert.deepEqual(hasArchive(y, retry), [0, false]);
});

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

test('chats.archives: a settled mixed file still identifies its shared upload', async (t) => {
  const x = await importStart(t);
  const branches = Array.from({ length: 24 }, (_, i) =>
    conversation('main', `Answer ${i}.`, Array<string>(24).fill('More.')),
  );
  const earlier = conversation('earlier', 'Answer 24.');
  await bringAgain(x, { root: oldFolder(t, { [path]: file(...branches, earlier) }) });
  await purge(x, answer(x, 23));
  const pending = conversation('main', 'Later.', Array<string>(22).fill('Still later.'));
  const archive = await x.upload(oldZip({ [other]: file(earlier, safe, pending) }));
  const personal = await x.bring({ archive, space: 'personal' });
  const work = await x.bring({ archive });
  assert.equal(work.report.chats?.leftOut, 1);
  assert.match(work.report.items[0]!.notes.join(' '), /earlier deletions/);
  const tap = await x.keepChats(work.id);
  assert.equal(tap.report.chats?.kept, 1);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE archive = ?', archive), 1);
  assert.deepEqual(hasArchive(x, archive), [1, true]);

  await purge(x, answer(x, 24));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  await assert.rejects(x.keepChats(personal.id), conflict('folder_gone'));
  const [row] = x.d.rows("SELECT chat FROM imported_chats WHERE text = 'Tomorrow.'");
  assert.ok(row);
  await purge(x, 'och:' + String(row['chat']));
  for (const { id } of [work, tap]) {
    const { report } = await ended(x.d, id);
    assert.equal(report.items[0]?.source, other, 'the unresolved branch still needs its file name');
  }
});
