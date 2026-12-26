import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { trouble } from '../../src/backup/destination.ts';
import { STALE_MS } from '../../src/backup/retention.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import { type BackupLab, GB, backupLab, flip } from '../support/backup-lab.ts';
import { FakeDestination } from '../support/fake-destination.ts';
import { DAY, HOUR, jobsOf } from '../support/jobs-lab.ts';

const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

/** Where the sealed copy of a file lies at the destination, by the newest set. */
async function storedAt(lab: BackupLab, plain: string | null): Promise<string> {
  const { manifest } = await lab.open(lab.sets().at(-1) ?? '');
  const found = manifest.blobs.find((b) => b.plain === plain);
  assert.ok(found !== undefined, 'the set names the file');
  return join(lab.to.root, 'blobs', `${found.stored}.age`);
}
/** Six nights, each with something new. */
async function nights(lab: BackupLab, count = 6): Promise<void> {
  for (let n = 0; n < count; n++) {
    await lab.say(`night ${n}`, 500);
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
}
const damagedIn = (lab: BackupLab): number[] => lab.runner.sets().map((s) => s.damaged);

test('blob.damaged_there: whoever finds it marks every set, and the next run makes all of them whole again', async (t) => {
  for (const [what, spoil] of [
    ['a changed byte', (path: string) => flip(path, -100)],
    ['a file that is gone', (path: string) => rmSync(path)],
  ] as const) {
    const lab = await backupLab(t);
    lab.configured();
    const picture = await lab.say('a picture', 3000);
    await nights(lab);
    const sets = lab.sets();
    spoil(await storedAt(lab, picture));
    for (const s of sets) await assert.rejects(lab.open(s), what);

    const tried = await lab.readBack();
    assert.equal(tried.bad.length, 1, what);
    assert.deepEqual(
      damagedIn(lab),
      sets.map(() => 1),
    );
    assert.equal(lab.runner.newestGood(), null);
    // Known also to the next process.
    lab.restart();
    assert.deepEqual(
      damagedIn(lab),
      sets.map(() => 1),
    );

    await lab.runner.run('nightly');
    assert.deepEqual([...new Set(damagedIn(lab))], [0], what);
    assert.ok(lab.sets().length === sets.length + 1);
    for (const s of lab.sets()) await lab.open(s);
    assert.equal(readdirSync(join(lab.to.root, 'blobs')).length, 7, 'the damaged file is gone');
    assert.deepEqual((await lab.readBack()).bad, []);
  }
});

test('blob.damaged_there: an index made again from the manifests does not trust the damaged file for long', async (t) => {
  const lab = await backupLab(t);
  const picture = await lab.say('a picture', 3000);
  await nights(lab, 3);
  flip(await storedAt(lab, picture), -100);
  await lab.readBack();
  rmSync(join(lab.dir.root, 'backup-index.json'));
  lab.restart();
  await lab.runner.run('nightly');
  await lab.readBack();
  await lab.runner.run('nightly');
  for (const s of lab.sets()) await lab.open(s);
});

test('blob.damaged_there: what is gone here too stays marked in the old sets, and the new ones are whole', async (t) => {
  const lab = await backupLab(t);
  const picture = await lab.say('a picture', 3000);
  const { b } = jobsOf(lab);
  lab.configured();
  await nights(lab, 3);
  flip(await storedAt(lab, picture), -100);
  await lab.readBack();
  lab.store.tx((tx) => lab.blobs.dropRef(tx, String(picture)));
  await lab.say('later');
  await b.run('nightly');
  assert.deepEqual(damagedIn(lab), [1, 1, 1, 0]);
  assert.equal(b.status().state, 'ok');
  assert.deepEqual(
    b.status().sets.map((s) => s.damaged),
    [1, 1, 1, undefined],
  );
});

test('restore_test.rotation: each file is read again within 90 days, and one missed week changes nothing', async (t) => {
  const lab = await backupLab(t);
  await lab.many(300);
  await lab.runner.run('nightly');
  const last = new Map<string, number>();
  let most = 0;
  for (let week = 0; week < 26; week++) {
    await lab.clock.advance(7 * DAY);
    if (week === 5) continue;
    const { opened } = await lab.readBack('light');
    for (const b of opened) last.set(b, lab.clock.now());
    if (last.size === 300) most = Math.max(most, lab.clock.now() - Math.min(...last.values()));
    assert.ok(opened.length <= 28, `${opened.length} in one week`);
  }
  assert.equal(last.size, 300);
  assert.ok(most <= 90 * DAY, `${most / DAY} days`);
});

test('blob.damaged_here: it does not end the backups, the set says what it lacks and the owner hears which one', async (t) => {
  const lab = await backupLab(t);
  await lab.say('a file', 3000);
  await lab.runner.run('nightly');
  for (const [n, spoil] of [
    (path: string): void => writeFileSync(path, 'not it'),
    (path: string): void => rmSync(path),
  ].entries()) {
    const lost = await lab.say('a photo of the harbour', 3000);
    spoil(join(lab.dir.blobs, String(lost)));
    await lab.clock.advance(DAY);
    await lab.say(`after it ${n}`, 700);
    const { set } = await lab.runner.run('nightly');
    const { manifest, bytes } = await lab.open(set);
    assert.ok(manifest.lost?.some((l) => l.plain === lost));
    assert.ok(bytes.includes(`after it ${n}`), 'the talk itself is safe');
  }
  const { b, notices, words } = jobsOf(lab);
  lab.configured();
  await b.run('nightly');
  assert.equal(b.status().state, 'damaged');
  assert.equal(b.status().filesLost, 2);
  assert.deepEqual(notices(), ['backup_file_lost']);
  assert.match(words('backup_file_lost')[0] ?? '', /2 pictures/);
  for (let day = 0; day < 30; day++) {
    await lab.clock.advance(DAY);
    await b.run('nightly');
  }
  assert.deepEqual(notices(), ['backup_file_lost'], 'told once');
  assert.ok(lab.sets().length > 14);
});

/** Damages the file as a bad place on the disk does, or as somebody who deletes it. */
const SPOILS = [(path: string) => rmSync(path), (path: string) => flip(path, 100)];

test('blob.damaged_here: a good copy at the destination is put back by itself, and the next notice says so in one line', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, words } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  const path = join(lab.dir.blobs, picture);
  const right = readFileSync(path);
  await b.run('nightly');
  for (const spoil of SPOILS) {
    spoil(path);
    await lab.clock.advance(DAY);
    // One that is gone is seen by a run. A changed byte is seen when the test reads both copies.
    await b.run('nightly');
    await lab.readBack();
    b.tellFiles();
    assert.ok(readFileSync(path).equals(right));
    assert.deepEqual([b.status().filesToPutBack, b.status().state], [undefined, 'ok']);
    const { set } = await lab.runner.run('nightly');
    assert.equal((await lab.open(set)).manifest.blobs.length, 1, 'the set has it');
  }
  assert.deepEqual(notices(), [], 'nobody is asked, and no card tells of it alone');
  const rows = lab.audit.entries.filter((e) => e.body['did'] === 'put_back').map((e) => e.body['files']);
  assert.deepEqual(rows, [[picture], [picture]]);

  for (const text of ['one', 'two']) {
    rmSync(join(lab.dir.blobs, String(await lab.say(text, 500))));
    await lab.clock.advance(DAY);
    await b.run('nightly');
  }
  const [first = '', second = ''] = words('backup_file_lost');
  assert.match(first, / 2 damaged files were put back from the backup\.$/);
  assert.ok(!second.includes('put back'), 'told once');
});

test('blob.damaged_here: the third repair, or many at once, says that the disk may be failing', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, words } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  await lab.many(12);
  await b.run('nightly');
  const breaks = async (files: string[], days: number): Promise<void> => {
    for (const f of files) rmSync(join(lab.dir.blobs, f));
    await lab.clock.advance(days * DAY);
    await b.run('nightly');
    for (const f of files) assert.ok(existsSync(join(lab.dir.blobs, f)));
  };
  // The same file each time, however long it takes.
  await breaks([picture], 1);
  await breaks([picture], 100);
  assert.deepEqual(notices(), []);
  await breaks([picture], 100);
  assert.deepEqual(notices(), ['disk_failing']);
  assert.match(
    words('disk_failing')[0] ?? '',
    /keep going bad.*how a disk fails.*3 damaged files were put back/,
  );
  // Another file each time, in a short while. The count began anew.
  const files = readdirSync(lab.dir.blobs).filter((f) => f !== picture && /^[0-9a-f]{64}$/.test(f));
  await breaks(files.slice(0, 1), 1);
  await breaks(files.slice(1, 2), 1);
  assert.equal(notices().length, 1);
  await breaks(files.slice(2, 3), 1);
  assert.equal(notices().length, 2);
  await breaks(files.slice(0, 10), 1);
  assert.equal(notices().length, 3, 'ten at once are enough');
});

test('blob.damaged_here: nothing is put back where there is no room for it', async (t) => {
  const lab = await backupLab(t);
  const { b, notices } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  const path = join(lab.dir.blobs, picture);
  await b.run('nightly');
  rmSync(path);
  // The run finds it, and the disk is full before the file is there.
  lab.to.beforeGet = (name) => {
    if (name.startsWith('blobs/')) throw new XinuError('disk_low', 'no room');
  };
  await b.run('nightly');
  let asked = 0;
  lab.to.beforeGet = (name) => {
    if (name.startsWith('blobs/')) asked += 1;
  };
  lab.free = 1;
  assert.equal(await b.putBack(), 0);
  assert.deepEqual([existsSync(path), asked], [false, 0], 'it is not even fetched');
  assert.deepEqual(notices(), []);
  lab.free = 100 * GB;
  assert.equal(await b.putBack(), 1);
  assert.ok(existsSync(path));
});

test('blob.damaged_here: "the backup still has it" is taken back when it turns out that it has not', async (t) => {
  const lab = await backupLab(t);
  const { b, notices } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  await b.run('nightly');
  rmSync(join(lab.dir.blobs, picture));
  lab.to.beforeGet = (name) => {
    if (name.startsWith('blobs/')) throw new XinuError('disk_low', 'no room');
  };
  for (let n = 0; n < 3; n++) {
    await lab.clock.advance(DAY);
    await b.run('nightly');
  }
  assert.deepEqual(notices(), ['backup_file_damaged']);
  lab.to.beforeGet = null;
  flip(await storedAt(lab, picture), -100);
  for (let n = 0; n < 3; n++) {
    await lab.clock.advance(DAY);
    await b.run('nightly');
  }
  assert.deepEqual(notices(), ['backup_file_damaged', 'backup_file_lost']);
  assert.equal(b.status().filesLost, 1);
});

test('blob.damaged_here: the owner is asked only when putting it back failed twice', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, words, hour } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  const path = join(lab.dir.blobs, picture);
  const right = readFileSync(path);
  await b.run('nightly');
  lab.to.beforeGet = (name) => {
    if (name.startsWith('blobs/')) throw new XinuError('disk_low', 'no room');
  };
  rmSync(path);
  await lab.clock.advance(DAY);
  await b.run('nightly');
  assert.deepEqual([b.status().filesToPutBack, b.status().state, notices()], [undefined, 'ok', []]);
  // Within the hour it tries again by itself.
  await hour();
  assert.deepEqual([b.status().filesToPutBack, b.status().state], [1, 'damaged']);
  await lab.clock.advance(DAY);
  await b.run('nightly');
  assert.deepEqual(notices(), ['backup_file_damaged']);
  assert.match(words('backup_file_damaged')[0] ?? '', /could not put it back.*from \d+ \w+\. Open Xinu Host/);
  lab.to.beforeGet = null;
  assert.equal(await b.putBack(), 1);
  assert.ok(readFileSync(path).equals(right));
  assert.deepEqual([b.status().filesToPutBack, b.status().state], [undefined, 'ok']);
});

test('blob.damaged_here: without the key every damaged file is one that the owner can help with', async (t) => {
  const lab = await backupLab(t);
  let hasKey = true;
  lab.parts = {
    ...lab.parts,
    key: () => (hasKey ? Promise.resolve(lab.key) : Promise.reject(trouble('not_configured'))),
  };
  lab.restart();
  const { b } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  await b.run('nightly');
  rmSync(join(lab.dir.blobs, picture));
  lab.to.beforeGet = (name) => {
    if (name.startsWith('blobs/')) throw new XinuError('disk_low', 'no room');
  };
  await b.run('nightly');
  assert.equal(b.status().filesToPutBack, undefined);
  hasKey = false;
  await assert.rejects(b.run('nightly'), reasonIs('not_configured'));
  assert.equal(b.status().filesToPutBack, 1);
});

test('blob.damaged_here: a file that is bad in both places is lost in the very set that finds it', async (t) => {
  const lab = await backupLab(t);
  const { b, notices } = jobsOf(lab);
  lab.configured();
  const picture = String(await lab.say('a photo of the harbour', 3000));
  await b.run('nightly');
  flip(await storedAt(lab, picture), -100);
  rmSync(join(lab.dir.blobs, picture));
  await lab.clock.advance(DAY);
  const { set } = await b.run('nightly');
  const { manifest } = await lab.open(set);
  assert.deepEqual([manifest.blobs, manifest.lost?.map((l) => l.plain)], [[], [picture]]);
  assert.deepEqual([b.status().filesLost, notices()], [1, ['backup_file_lost']]);
});

test('blob.let_go: a lost file is counted no more and its talk says so, until a disk with a good copy comes back', async (t) => {
  const lab = await backupLab(t);
  const picture = String(await lab.say('a photo of the harbour', 3000));
  const path = join(lab.dir.blobs, picture);
  const right = readFileSync(path);
  // The first disk has the file. The owner takes another one, and there it was damaged before the first set.
  const old = lab.to;
  await lab.runner.run('nightly');
  const outside = `${old.root}-2`;
  mkdirSync(outside);
  const disk = { now: new FakeDestination(outside, lab.dir.root) };
  lab.parts = { ...lab.parts, destination: () => disk.now };
  lab.restart();
  const { b, notices } = jobsOf(lab);
  lab.configured();
  flip(path, 100);
  await b.run('nightly');
  assert.deepEqual([b.status().filesLost, b.status().state], [1, 'damaged']);

  await assert.rejects(b.letGo(2), { code: 'conflict' });
  await b.letGo(1);
  assert.deepEqual([b.status().filesLost, b.status().state], [undefined, 'ok']);
  const shown = (): unknown[] =>
    lab.store
      .readTx((r) => r.prepare('SELECT blocks FROM messages').all())
      .flatMap((m) => JSON.parse(String(m['blocks'])) as { type: string; name?: string; lost?: boolean }[])
      .flatMap((x) => (x.type === 'attachment' ? [[x.name, x.lost]] : []));
  assert.deepEqual(shown(), [['a.png', true]]);
  const said = lab.audit.entries.filter((e) => e.body['did'] === 'let_file_go').map((e) => e.body);
  assert.deepEqual(
    said.map(({ file, name }) => [file, name]),
    [[picture, 'a.png']],
  );
  // The next set lacks it still, also in the eyes of a new process.
  await lab.clock.advance(DAY);
  await b.run('nightly');
  lab.restart();
  const later = jobsOf(lab);
  assert.deepEqual([later.b.status().filesLost, later.b.status().state], [undefined, 'ok']);
  assert.deepEqual(notices(), ['backup_file_lost'], 'no second word on it');

  disk.now = old;
  lab.configured();
  await later.b.run('nightly');
  assert.ok(readFileSync(path).equals(right));
  assert.deepEqual(shown(), [['a.png', undefined]]);
  assert.deepEqual(
    later.b.status().sets.map((x) => x.damaged ?? 0),
    [0, 0],
    'what the other disk lacked is no damage here',
  );
  assert.equal(later.b.status().filesLost, undefined);
});

test('database.damaged: no new set replaces a good one, and the owner hears it at once', async (t) => {
  const lab = await backupLab(t);
  const { b, notices } = jobsOf(lab);
  lab.configured();
  await lab.say('good words');
  await b.run('nightly');
  const sets = lab.sets();
  spoilCopies(t, lab, DANGLING);
  await lab.clock.advance(HOUR);
  await assert.rejects(b.run('nightly'), reasonIs('copy_damaged'));
  assert.deepEqual(lab.sets(), sets);
  await lab.open(sets[0] ?? '');
  assert.deepEqual(notices(), ['backup_data_damaged']);
  await lab.clock.advance(20 * DAY);
  await assert.rejects(b.run('nightly'), reasonIs('copy_damaged'));
  assert.deepEqual(lab.sets(), sets);
});

const DANGLING =
  "INSERT INTO approval_keys (key_id, device_id, pub, state, created_at) VALUES ('k', 'no such device', 'p', 'active', 0)";
/** An index that lacks a row: the database can be read, and gives wrong answers. */
const INDEX_LACKS = [
  'PRAGMA writable_schema = ON',
  "UPDATE sqlite_schema SET sql = replace(sql, 'refs = 0', 'refs > 0') WHERE name = 'blobs_unused'",
].join('; ');
/** Does this to each copy of the database before it is looked at, as if the live one had been so. */
function spoilCopies(t: TestContext, lab: BackupLab, sql: string): void {
  watchFaults((point) => {
    if (point !== 'after_snapshot') return;
    const db = new DatabaseSync(join(lab.dir.root, 'backup', 'staging', 'db.sqlite'), {
      ...{ enableForeignKeyConstraints: false, defensive: false },
    });
    db.exec(sql);
    db.close();
  });
  t.after(() => watchFaults(null));
}

test('set.checked: a copy with a row that points nowhere, or an index that lies, is never sealed', async (t) => {
  const lab = await backupLab(t);
  await lab.say('a file', 100);
  const { set } = await lab.runner.run('nightly');
  for (const sql of [DANGLING, INDEX_LACKS]) {
    spoilCopies(t, lab, sql);
    await lab.clock.advance(DAY);
    await assert.rejects(lab.runner.run('nightly'), reasonIs('copy_damaged'), sql);
    assert.deepEqual(lab.sets(), [set]);
  }
});

/** Twelve nights with a purge in the middle, more than seven days ago for every set before it. */
async function withOldPurge(t: TestContext): Promise<BackupLab> {
  const lab = await backupLab(t);
  await lab.say('the words that go');
  lab.purge('tmb_1');
  await nights(lab, 12);
  return lab;
}

test('ledger.rebuilt: old purges under new numbers make no set stale, and the first two runs delete nothing', async (t) => {
  const lab = await withOldPurge(t);
  const sets = lab.sets();
  assert.equal(sets.length, 12);
  // The file was lost: what memory knows comes back with numbers above all that ever were.
  lab.ledgerAgain([{ n: 40, id: 'tmb_1', at: lab.ledger.list[0]?.at ?? 0 }]);
  assert.deepEqual(lab.runner.stale(), []);
  lab.purge('tmb_2', { at: lab.clock.now() - STALE_MS - 1 });
  for (const more of [1, 2]) {
    await lab.say(`run ${more}`);
    await lab.runner.run('nightly');
    assert.equal(lab.sets().length, 12 + more, 'nothing goes yet');
  }
  await lab.say('run 3');
  await lab.runner.run('nightly');
  assert.equal(lab.sets().length, 1, 'the purge that they do not know takes them all');
});
