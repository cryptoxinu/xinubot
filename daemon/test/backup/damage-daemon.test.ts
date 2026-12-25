import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { BackupStatus, Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { Whereabouts } from '../../src/backup/whereabouts.ts';
import { partsOf } from '../../src/restore/fetch.ts';
import { messageParts } from '../../src/runtime/input.ts';
import { flip, openSet, setsIn } from '../support/backup-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot, typed } from '../support/temp-store.ts';
import { rested, says, tryRestore } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** A daemon with a chosen disk and a first set, and a way to send it pictures. */
async function withPictures(t: TestContext) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, [says('Nice.'), says('Nice.'), says('Nice.')], {
    backup: { root: disk, key: JSON.stringify(key) },
  });
  const thread = await d.thread();
  const backups = d.host.port('backupService');
  const send = async (name: string): Promise<{ sha256: string; bytes: Buffer }> => {
    const bytes = randomBytes(4000);
    const headers = { 'content-type': 'text/plain' };
    await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), { headers });
    const sha256 = sha256Hex(bytes);
    const file = { type: 'attachment', blob: sha256, name, mediaType: 'text/plain', size: bytes.length };
    const blocks = [...typed('Look'), { ...file, inputKind: 'attached' }] as unknown as Json;
    const { runId } = await d.phone.change('POST', `/threads/${thread}/messages`, { blocks });
    await d.settled(runId as string);
    return { sha256, bytes };
  };
  const run = async (): Promise<BackupStatus> => {
    await d.phone.change('POST', '/backup/run', {});
    await rested(d);
    await backups.idle();
    return rested(d);
  };
  const configure = async (): Promise<void> => {
    await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    await rested(d);
    await backups.idle();
  };
  return { d, disk, key, thread, backups, send, run, configure };
}
/** The notices with this code: the talk that each stands in, and its words. */
const notices = (d: WholeDaemon, code: string): { thread: unknown; text: string }[] =>
  d
    .rows(
      `SELECT thread_id, json_extract(body, '$.text') AS text FROM cards
       WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY rowid`,
      code,
    )
    .map((r) => ({ thread: r['thread_id'], text: String(r['text']) }));

test('blob.damaged_there: the drill finds it, the owner hears it, the next run repairs it, and a Mac that is lost before that is restored without it', async (t) => {
  const { d, disk, key, backups, send, run, configure } = await withPictures(t);
  const spoiled = await send('the-mill.txt');
  const right = await send('the-harbour.txt');
  await configure();
  const [set = ''] = setsIn(disk);
  const { manifest } = await openSet(t, disk, key, set);
  const stored = manifest.blobs.find((b) => b.plain === spoiled.sha256)?.stored;
  flip(join(disk, 'blobs', `${stored}.age`), -100);

  assert.equal((await rested(d)).state, 'ok', 'nobody has looked yet');
  await d.mac.call('daemon.restore_drill', {});
  await backups.idle();
  const found = await rested(d);
  assert.deepEqual([found.state, found.sets[0]?.damaged, found.lastDrillAt], ['damaged', 1, undefined]);
  assert.match(notices(d, 'restore_test_failed')[0]?.text ?? '', /could not open.*sent again/);

  // The Mac is lost now. The program itself stops, says which file it is, and goes on when the owner has read it.
  const mac = newMac(t, { disk, key, set });
  assert.equal((await tryRestore(t, mac)).status, null);
  assert.equal(mac.files.journal()?.error, 'files_lost');
  const names = JSON.parse(readFileSync(partsOf(mac.files.staging).lost, 'utf8')) as Whereabouts[];
  assert.deepEqual(
    names.map((n) => [n.sha256, n.kind, n.name]),
    [[spoiled.sha256, 'file', 'the-mill.txt']],
  );
  const j = mac.files.journal();
  assert.ok(j !== null);
  mac.files.write({ ...j, without: names.map((n) => n.sha256) });
  const done = await tryRestore(t, mac);
  assert.deepEqual(done.status?.report['lost'], [spoiled.sha256], done.lines.slice(-5).join('\n'));
  assert.ok(readFileSync(join(mac.root, 'blobs', right.sha256)).equals(right.bytes));
  rmSync(disk, { recursive: true });
  mkdirSync(disk);
  // That Mac has claimed the disk. The first one gets a new one, and what was found on the old one is over.
  await configure();
  flip(join(disk, 'blobs', `${await storedOf(t, disk, key, spoiled.sha256)}.age`), -100);
  await d.mac.call('daemon.restore_drill', {});
  await backups.idle();
  assert.equal((await rested(d)).state, 'damaged');
  const repaired = await run();
  assert.deepEqual(
    [repaired.state, repaired.sets.map((s) => s.damaged)],
    ['ok', repaired.sets.map(() => undefined)],
  );
  for (const s of setsIn(disk)) await openSet(t, disk, key, s);
  assert.ok((await d.mac.call('daemon.restore_drill', {})).ok);
  await backups.idle();
  assert.ok((await rested(d)).lastDrillAt !== undefined);
});
async function storedOf(
  t: TestContext,
  disk: string,
  key: Awaited<ReturnType<typeof deriveBundle>>,
  plain: string,
): Promise<string> {
  const { manifest } = await openSet(t, disk, key, setsIn(disk).at(-1) ?? '');
  return manifest.blobs.find((b) => b.plain === plain)?.stored ?? '';
}

test('blob.damaged_here: a good copy comes back by itself, what is lost is said in its talk, and the owner lets it go', async (t) => {
  const { d, disk, key, thread, send, run, configure, backups } = await withPictures(t);
  const old = await send('the-mill.txt');
  await configure();
  const gone = await send('the-harbour.txt');
  const at = (sha256: string): string => join(d.root, 'blobs', sha256);
  rmSync(at(old.sha256));
  rmSync(at(gone.sha256));
  const s = await run();
  assert.ok(readFileSync(at(old.sha256)).equals(old.bytes));
  assert.deepEqual([s.state, s.filesLost, s.filesToPutBack, s.destination], ['damaged', 1, undefined, 'ok']);
  assert.deepEqual(notices(d, 'backup_file_damaged'), []);
  const [lost, ...more] = notices(d, 'backup_file_lost');
  assert.deepEqual([lost?.thread, more], [thread, []]);
  assert.match(
    lost?.text ?? '',
    /^The file of .* is damaged on this Mac, and no backup has it\..* 1 damaged file was put back from the backup\.$/,
  );
  // Another number is not what the owner has read.
  await assert.rejects(d.mac.call('daemon.backup_let_go', { files: 2 }));
  assert.deepEqual(await d.mac.call('daemon.backup_let_go', { files: 1 }), { ok: true });
  const after = await run();
  assert.deepEqual([after.state, after.filesLost], ['ok', undefined]);
  assert.equal(notices(d, 'backup_file_lost').length, 1, 'told once');

  // The message keeps its place and says what became of the file, on the phone and to the model.
  const { messages } = await d.phone.snapshot();
  const files = messages
    .flatMap((m) => m.blocks)
    .flatMap((x) => (x.type === 'attachment' ? [[x.name, x.lost]] : []));
  assert.deepEqual(files.toSorted(), [
    ['the-harbour.txt', true],
    ['the-mill.txt', undefined],
  ]);
  // A conversation that is built anew has the line; one that goes on keeps the words it had.
  const told = JSON.stringify(messages.flatMap((m) => messageParts(m.blocks)));
  assert.match(told, /the-harbour\.txt[^\]]*lost: it was damaged/);
  assert.doesNotMatch(told, /the-mill\.txt[^\]]*lost/);

  // A restore names a file that was let go, and asks nothing about it.
  await run();
  await backups.idle();
  await d.stop();
  const mac = newMac(t, { disk, key, set: setsIn(disk).at(-1) ?? '' });
  const done = await tryRestore(t, mac);
  const { lost: broken, lostBefore } = done.status?.report ?? {};
  assert.deepEqual([broken, lostBefore], [[], [gone.sha256]], done.lines.slice(-5).join('\n'));
  assert.ok(readFileSync(join(mac.root, 'blobs', old.sha256)).equals(old.bytes));
});

test('blob.lost_for_good: the weekly test and the drill pass for all that the set promises, and fail again for one file more', async (t) => {
  const { d, disk, key, backups, send, run, configure } = await withPictures(t);
  const gone = await send('the-mill.txt');
  const other = await send('the-harbour.txt');
  rmSync(join(d.root, 'blobs', gone.sha256));
  // The owner has not said a word about the file, and an account may be connected all the same.
  await configure();
  const s = await rested(d);
  assert.deepEqual([s.state, s.filesLost], ['damaged', 1]);
  assert.ok(s.lastTestAt !== undefined, 'the first set was tested');
  assert.equal(backups.mayConnect(), null);
  await d.mac.call('daemon.restore_drill', {});
  await backups.idle();
  assert.ok((await rested(d)).lastDrillAt !== undefined);
  assert.equal(await backups.test(), true, 'the weekly one');
  assert.deepEqual([backups.testState(), notices(d, 'restore_test_failed')], ['ok', []]);
  const report = await d.host.port('restoreService').test('drill');
  assert.deepEqual([report.lost, report.lostBefore], [[], [gone.sha256]]);

  // One that the set promises goes bad at the destination: that is a new fault, and is heard.
  flip(join(disk, 'blobs', `${await storedOf(t, disk, key, other.sha256)}.age`), -100);
  assert.equal(await backups.test(), false);
  assert.deepEqual([backups.testState(), notices(d, 'restore_test_failed').length], ['failed', 1]);
  // The next run sends it again, and its own test passes.
  const after = await run();
  assert.deepEqual([after.filesLost, backups.testState()], [1, 'ok']);

  // One more that is lost here for good: the owner hears of that one, and the tests go on passing.
  const third = await send('the-bridge.txt');
  rmSync(join(d.root, 'blobs', third.sha256));
  assert.equal((await run()).filesLost, 2);
  assert.equal(notices(d, 'backup_file_lost').length, 2);
  assert.equal(await backups.test(undefined, 'drill'), true);
});
