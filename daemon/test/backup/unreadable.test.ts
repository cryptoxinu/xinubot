import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { trouble } from '../../src/backup/destination.ts';
import { FolderDestination } from '../../src/backup/folder-destination.ts';
import { HelperDestination } from '../../src/backup/helper-destination.ts';
import { XinuError } from '../../src/errors.ts';
import type { Helper } from '../../src/helper/client.ts';
import { type BackupLab, backupLab } from '../support/backup-lab.ts';
import { DAY, HOUR, jobsOf } from '../support/jobs-lab.ts';
import { tempRoot } from '../support/temp-store.ts';

const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;
const [BLOB, SET] = [`blobs/${'ab'.repeat(32)}.age`, '20261224T033000Z-e7-s1200'];

test('place.unreadable: a listing is whole or an error, and only a folder that was never made is empty', async (t) => {
  const root = tempRoot(t);
  const [disk, data] = [join(root, 'disk'), join(root, 'data')];
  for (const folder of [disk, data]) mkdirSync(folder, { recursive: true });
  const to = new FolderDestination({ root: disk, dataDir: data });
  assert.deepEqual(await to.list(''), []);
  for (const name of [BLOB, `sets/${SET}/db.age`, `sets/${SET}/manifest.age`]) {
    mkdirSync(dirname(join(disk, name)), { recursive: true });
    writeFileSync(join(disk, name), 'sealed');
  }
  assert.equal((await to.list('')).length, 3);
  for (const folder of [`sets/${SET}`, 'sets', 'blobs']) {
    chmodSync(join(disk, folder), 0);
    await assert.rejects(to.list(''), reasonIs('destination_unreadable'), folder);
    await assert.rejects(to.list(folder.startsWith('sets') ? 'sets/' : 'blobs/'), folder);
    chmodSync(join(disk, folder), 0o700);
  }
  chmodSync(join(disk, BLOB), 0);
  await assert.rejects(to.get(BLOB, join(data, 'x')), reasonIs('destination_unreadable'));
  chmodSync(join(disk, BLOB), 0o600);
  assert.equal((await to.list('')).length, 3);
});

test('place.unreadable: a disk that does not answer in time is said to be silent, not gone or damaged', async (t) => {
  for (const code of ['timeout', 'outcome_unknown'] as const) {
    const helper = { call: () => Promise.reject(new XinuError(code, 'no answer')) } as unknown as Helper;
    const to = new HelperDestination({ helper, dataDir: tempRoot(t) });
    await assert.rejects(to.stat(), reasonIs('destination_silent'));
    await assert.rejects(to.list('blobs/'), reasonIs('destination_silent'));
    await assert.rejects(to.get(BLOB, 'x'), reasonIs('destination_silent'));
  }
});

/** Three sets, and a file that a cut run left, so that the clearing has something to do. */
async function threeNights(t: TestContext): Promise<{ lab: BackupLab; blobs: () => number }> {
  const lab = await backupLab(t);
  lab.configured();
  for (const n of [1, 2]) {
    await lab.say(`night ${n}`, 3000);
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
  await lab.say('night 3', 3000);
  const folder = join(lab.to.root, 'blobs');
  writeFileSync(join(folder, `${randomBytes(32).toString('hex')}.age`), 'x');
  return { lab, blobs: () => readdirSync(folder).length };
}

test('clearing.unreadable: whichever look at the disk fails or lies, no set loses a file and the run is not good', async (t) => {
  for (const how of ['refuses', 'shows nothing'] as const)
    for (const prefix of ['sets/', 'blobs/'])
      for (let at = 1; ; at++) {
        const { lab } = await threeNights(t);
        const list = lab.to.list.bind(lab.to);
        let looks = 0;
        lab.to.list = (asked) => {
          if (asked !== prefix || ++looks !== at) return list(asked);
          return how === 'refuses' ? Promise.reject(trouble('destination_unreadable')) : Promise.resolve([]);
        };
        const before = lab.runner.newestGood()?.name;
        const what = `${how}, look ${at} at ${prefix}`;
        const failed = await lab.runner.run('nightly').then(
          () => null,
          (e: unknown) => e,
        );
        lab.to.list = list;
        const wasHit = looks >= at;
        if (wasHit && how === 'refuses') assert.ok(reasonIs('destination_unreadable')(failed), what);
        assert.ok(lab.sets().includes(before ?? ''), what);
        for (const set of lab.sets()) await lab.open(set);
        // The next night finds everything as it was, and tidies up.
        await lab.clock.advance(DAY);
        await lab.runner.run('nightly');
        for (const set of lab.sets()) await lab.open(set);
        assert.equal((await lab.readBack()).bad.length, 0, what);
        assert.equal(readdirSync(join(lab.to.root, 'blobs')).length, 3, what);
        if (!wasHit) break;
      }
});

test('clearing.unreadable: a set that stays and cannot be read stops all removing, for days, and then counts as damaged', async (t) => {
  const { lab, blobs } = await threeNights(t);
  const { b, words } = jobsOf(lab);
  const [old = ''] = lab.sets();
  const good = b.status().lastGoodAt;
  lab.to.beforeGet = (name) => {
    if (name === `sets/${old}/manifest.age`) throw trouble('destination_unreadable');
  };
  // Of the sets that these runs leave, only the newest three stay. Nothing that was there before goes.
  const before = [...lab.sets(), 'blobs/'];
  const removed = (): string[] =>
    lab.to.calls.filter((c) => c.startsWith('remove ') && before.some((name) => c.includes(name)));
  for (let day = 0; day < 6; day++) {
    await assert.rejects(b.run('nightly'), reasonIs('destination_unreadable'));
    await b.idle();
    assert.deepEqual(removed(), [], `day ${day}`);
    await lab.clock.advance(DAY);
  }
  assert.equal(b.status().lastGoodAt, good, 'none of these runs is a good one');
  assert.equal(b.status().destination, 'destination_unreadable');
  await b.housekeeping();
  await b.idle();
  assert.match(words('backup_failed')[0] ?? '', /could not be read or written, so nothing there was deleted/);
  // The disk gives everything but this one file, so it is that file.
  await b.run('nightly');
  assert.equal(lab.runner.sets().find((s) => s.name === old)?.damaged, 1);
  assert.equal(blobs(), 4, 'nobody knows what it named, so all of them stay');
  await b.idle();
});

test('clearing.unreadable: the word of the owner to delete a set waits too, and works once the disk can be read', async (t) => {
  const { lab } = await threeNights(t);
  await lab.runner.run('nightly');
  const [old = '', next = ''] = lab.sets();
  lab.purge('tmb_1');
  lab.to.beforeGet = (name) => {
    if (name === `sets/${next}/manifest.age`) throw trouble('destination_unreadable');
  };
  await assert.rejects(lab.runner.keep(old, false), reasonIs('destination_unreadable'));
  assert.ok(lab.sets().includes(old));
  lab.to.beforeGet = null;
  await lab.runner.keep(old, false);
  assert.ok(!lab.sets().includes(old));
  for (const set of lab.sets()) await lab.open(set);
});

test('blob.unreadable: a file that cannot be read just now is not damaged, and one that never can be is sent again', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  await lab.say('one', 5000);
  await lab.say('two', 6000);
  await lab.runner.run('nightly');
  const refuse = (): void => {
    lab.to.beforeGet = (name) => {
      if (name.startsWith('blobs/')) throw trouble('destination_unreadable');
    };
  };
  const sent = (): number => lab.to.calls.filter((c) => c.startsWith('put blobs/')).length;
  refuse();
  const first = await lab.readBack();
  assert.deepEqual([first.unread.length, first.bad.length, lab.runner.newestGood() !== null], [2, 0, true]);
  lab.to.beforeGet = null;
  assert.equal((await lab.readBack()).opened.length, 2);
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  assert.equal(sent(), 2, 'nothing is sent anew');

  // A week later still: a place on the disk that has gone bad.
  refuse();
  await lab.readBack();
  await lab.clock.advance(3 * DAY);
  await lab.readBack();
  assert.ok(lab.runner.newestGood() !== null);
  await lab.clock.advance(4 * DAY);
  await lab.readBack();
  assert.equal(lab.runner.newestGood(), null);
  lab.to.beforeGet = null;
  await lab.runner.run('nightly');
  assert.equal(sent(), 4);
  assert.equal((await lab.readBack()).opened.length, 2);
  assert.ok(lab.runner.sets().every((s) => s.damaged === 0));
});

test('backup.why: the reason is in the state and the notice, and what could not be tested is tested again', async (t) => {
  const lab = await backupLab(t);
  let refuses: 'destination_unreadable' | 'destination_silent' | null = 'destination_silent';
  const asked: number[] = [];
  const { b, words, notices, hour } = jobsOf(lab, {
    test: () => (set) => {
      asked.push(lab.clock.now());
      return refuses === null
        ? Promise.resolve({ set: set ?? '', ok: true })
        : Promise.reject(trouble(refuses));
    },
  });
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  assert.deepEqual([notices(), b.testState()], [['restore_test_not_read'], 'failed']);
  assert.match(words('restore_test_not_read')[0] ?? '', /could not be tested.*does not answer.*permission/);
  refuses = null;
  await lab.clock.advance(25 * HOUR);
  await hour();
  assert.deepEqual([asked.length, b.testState()], [2, 'never']);

  lab.to.stat = () => Promise.reject(trouble('destination_silent'));
  await hour();
  assert.deepEqual([b.status().state, b.status().destination], ['failed', 'destination_silent']);
});
