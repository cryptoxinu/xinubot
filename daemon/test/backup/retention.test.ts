import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { trouble } from '../../src/backup/destination.ts';
import {
  type KnownSet,
  type PurgeLine,
  STALE_MS,
  isStale,
  keptByAge,
  toRemove,
} from '../../src/backup/retention.ts';
import { blobName, inOrder, readSetName, setName } from '../../src/backup/set.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { type BackupLab, backupLab, plainFiles } from '../support/backup-lab.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOON = Date.UTC(2027, 0, 4, 12); // a Monday
const ZONE = 'Europe/Berlin';
const set = (at: number, headSeq: number, o: Partial<KnownSet> = {}): KnownSet => {
  const name = readSetName(setName(at, o.epoch ?? 1, headSeq));
  if (name === null) throw new Error('no such name');
  return { ...name, purges: [], kept: null, damaged: 0, ...o };
};
const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

test('retention.table: 120 nights leave the last 14 days and one set for each of the 8 weeks before', () => {
  let sets: KnownSet[] = [];
  for (let day = 0; day < 120; day++) {
    const made = set(NOON + day * DAY, 10 + day);
    sets.push(made);
    const gone = toRemove({ sets, purges: [], verified: made.name, now: made.at, zone: ZONE });
    sets = sets.filter((s) => !gone.includes(s.name));
  }
  const days = sets.map((s) => (s.at - NOON) / DAY);
  assert.deepEqual(
    days.slice(-14),
    Array.from({ length: 14 }, (_, i) => 106 + i),
  );
  // Day 105 is a Monday, so the eight before it are the Sundays, and itself for its own week.
  assert.deepEqual(days.slice(0, -14), [55, 62, 69, 76, 83, 90, 97, 104, 105].slice(-8));
});

test('retention.table: a clock that jumps empties nothing, and the order of the sets is that of the data', () => {
  const sets = [
    set(NOON, 1),
    set(NOON + 400 * DAY, 2), // the clock ran ahead
    set(NOON + DAY, 3),
    set(NOON - 5000 * DAY, 4), // and back
    set(NOON + 2 * DAY, 5),
  ];
  const last = sets.at(-1) as KnownSet;
  assert.deepEqual(toRemove({ sets, purges: [], verified: last.name, now: last.at, zone: ZONE }), []);
  assert.equal(keptByAge(sets, ZONE).size, 5);
  // Two of one day: the later data stays, whatever the clock said. After a restore the epoch goes first.
  const [early, late] = [set(NOON + 3600_000, 7), set(NOON, 8)];
  assert.deepEqual([...keptByAge([late, early], ZONE)], [late.name]);
  const restored = set(NOON + 60_000, 2, { epoch: 9 });
  assert.deepEqual([...keptByAge([restored, early, late], ZONE)], [restored.name]);
  assert.deepEqual([restored, late, early].sort(inOrder).at(-1), restored);
  // Without a good set nothing goes at all.
  assert.deepEqual(toRemove({ sets, purges: [], verified: 'none', now: 0, zone: ZONE }), []);
});

test('retention.table: a set that the owner keeps is not counted, and a later purge ends that', () => {
  const purges: PurgeLine[] = [{ n: 1, id: 'tmb_1', at: NOON }];
  const kept = set(NOON - DAY, 1, { kept: ['tmb_1'] });
  const old = set(NOON - DAY, 2);
  const best = set(NOON + 8 * DAY, 9, { purges: ['tmb_1'] });
  const sets = [kept, old, best];
  const at = (now: number, more: PurgeLine[] = [], verified = best): string[] =>
    toRemove({ sets, purges: [...purges, ...more], verified: verified.name, now, zone: ZONE });
  assert.deepEqual(
    [isStale(kept, purges), isStale(old, purges), isStale(best, purges)],
    [false, true, false],
  );
  assert.deepEqual(at(NOON + STALE_MS - 1), []);
  assert.deepEqual(at(NOON + STALE_MS), [old.name]);
  // The newest good set does not know the second purge, so nothing goes for it.
  const second = { n: 2, id: 'tmb_2', at: NOON + DAY };
  assert.deepEqual(at(NOON + 40 * DAY, [second]), [old.name]);
  const newer = set(NOON + 9 * DAY, 12, { purges: ['tmb_1', 'tmb_2'] });
  sets.push(newer);
  assert.deepEqual(at(NOON + 40 * DAY, [second], newer), [kept.name, old.name, best.name]);
});

test('retention.table: the set of a restore outlives its day, and a purge still takes it away', () => {
  const from = set(NOON, 5);
  const best = set(NOON + 3600_000, 6, { epoch: 9, purges: ['tmb_1'] });
  const o = { sets: [from, best], verified: best.name, now: best.at, zone: ZONE };
  assert.deepEqual(toRemove({ ...o, purges: [] }), [from.name]);
  assert.deepEqual(toRemove({ ...o, purges: [], held: [from.name] }), []);
  const purges = [{ n: 1, id: 'tmb_1', at: NOON }];
  assert.deepEqual(toRemove({ ...o, purges, held: [from.name] }), []);
  assert.deepEqual(toRemove({ ...o, purges, held: [from.name], now: NOON + STALE_MS }), [from.name]);
});

test('retention.table: the set that was read back and all newer ones stay, whatever else the table says', () => {
  const older = set(NOON - DAY, 1);
  const best = set(NOON, 5);
  const newer = [set(NOON + 60_000, 6), set(NOON + 120_000, 7)];
  const o = { sets: [older, best, ...newer], purges: [], now: NOON + DAY, zone: ZONE };
  // By age only the last of the day would stay.
  assert.deepEqual([...keptByAge(o.sets, ZONE)], [newer[1]?.name, older.name]);
  assert.deepEqual(toRemove({ ...o, verified: best.name }), []);
  // Nor does a purge take them: the verified one does not know it.
  const purges = [{ n: 1, id: 'tmb_1', at: NOON - 30 * DAY }];
  assert.deepEqual(toRemove({ ...o, purges, verified: best.name }), []);
  // Of one that knows it, the older ones go, and still nothing that is newer.
  const knows = { ...best, purges: ['tmb_1'] };
  const sets = [older, knows, ...newer];
  assert.deepEqual(toRemove({ ...o, sets, purges, verified: best.name }), [older.name]);
});

test('retention.table: of one day or week a set that is whole stays before a newer one that is damaged', () => {
  const [whole, damaged] = [set(NOON, 1), set(NOON + 3600_000, 2, { damaged: 1 })];
  assert.deepEqual([...keptByAge([whole, damaged], ZONE)], [whole.name]);
  const days = Array.from({ length: 14 }, (_, i) => set(NOON + (20 + i) * DAY, 10 + i));
  const week = [set(NOON + DAY, 3), set(NOON + 2 * DAY, 4, { damaged: 2 })];
  const kept = keptByAge([...week, ...days], ZONE);
  assert.deepEqual(
    week.map((s) => kept.has(s.name)),
    [true, false],
  );
});

test('destination.missing and prune.new_set_first: away for 40 days, and no old set goes before a new one is good', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the words that go');
  const nights = [];
  for (let night = 0; night < 3; night++) {
    nights.push((await lab.runner.run('nightly')).set);
    await lab.clock.advance(DAY);
    await lab.say(`night ${night}`);
  }
  lab.to.present = false;
  lab.purge('tmb_1');
  await lab.clock.advance(40 * DAY);
  await assert.rejects(lab.runner.run('nightly'), reasonIs('destination_missing'));
  assert.deepEqual(lab.runner.olderSets(), {
    count: 3,
    deleteBy: lab.ledger.list[0]!.at + STALE_MS,
    waitsForNewSet: true,
  });
  lab.to.present = true;
  // It comes back, and the first new set does not get through.
  for (const part of ['db.age', 'manifest.age']) {
    lab.to.before = (name) => {
      if (name.endsWith(part)) throw new Error('the plug was pulled');
    };
    await assert.rejects(lab.runner.run('nightly'));
    assert.deepEqual(lab.sets(), nights, part);
  }
  lab.to.before = null;
  const { set: fresh } = await lab.runner.run('nightly');
  assert.deepEqual(lab.sets(), [fresh]);
  assert.deepEqual(lab.runner.olderSets(), { count: 0, deleteBy: null, waitsForNewSet: false });
  assert.deepEqual(
    lab.audit.entries.slice(-2).map((e) => e.body['did']),
    ['prune', 'run'],
    'a run is a good one once what it cleared away is gone',
  );
});

test('prune.new_set_first: with no new set the last one outlives its day and goes on the word of the owner alone', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the words that go');
  const { set: only } = await lab.runner.run('nightly');
  lab.purge('tmb_1');
  await lab.clock.advance(30 * DAY);
  lab.free = 0;
  await assert.rejects(lab.runner.run('pre_prune'));
  assert.deepEqual(lab.sets(), [only]);
  // Kept: it stays although a new set knows the purge. Then the owner thinks again.
  lab.free = 1e12;
  await lab.runner.keep(only, true);
  const { set: fresh } = await lab.runner.run('pre_prune');
  assert.deepEqual(lab.sets(), [only, fresh]);
  assert.deepEqual(
    lab.runner.sets().map((s) => s.kept),
    [['tmb_1'], null],
  );
  // Known also to a new process whose index is lost.
  rmSync(join(lab.dir.root, 'backup-index.json'));
  lab.restart();
  await lab.runner.run('nightly');
  assert.ok(lab.sets().includes(only));
  await lab.runner.keep(only, false);
  assert.ok(lab.sets().includes(only), 'it only is no longer marked');
  await lab.runner.keep(only, false);
  assert.ok(!lab.sets().includes(only), 'and now it is stale, so it goes');

  lab.purge('tmb_2');
  const [last] = lab.sets();
  await lab.runner.keep(String(last), false);
  assert.deepEqual(lab.sets(), [], 'also the last one');
});

test('prune.new_set_first: the mark on the disk counts, also when the Mac was stopped before it knew of it', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the words that go');
  const { set: kept } = await lab.runner.run('nightly');
  lab.purge('tmb_1');
  const index = join(lab.dir.root, 'backup-index.json');
  const before = readFileSync(index);
  await lab.runner.keep(kept, true);
  writeFileSync(index, before);
  lab.restart();
  await lab.clock.advance(8 * DAY);
  await lab.runner.run('nightly');
  assert.ok(lab.sets().includes(kept));
  assert.deepEqual(
    lab.runner.sets().map((s) => s.kept),
    [['tmb_1'], null],
  );

  // A second purge, and the disk does not say whether the owner has kept it again: nothing goes on a guess.
  lab.purge('tmb_2');
  await lab.clock.advance(8 * DAY);
  lab.to.beforeGet = (name) => {
    if (name.endsWith('kept.age')) throw trouble('destination_unreadable');
  };
  await assert.rejects(lab.runner.run('nightly'), reasonIs('destination_unreadable'));
  assert.ok(lab.sets().includes(kept));
  lab.to.beforeGet = null;
  await lab.runner.run('nightly');
  assert.ok(!lab.sets().includes(kept), 'the mark names the first purge alone');
});

test('sets.stale: a purge that keeps the older sets marks them once, and a later one asks again', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the words that go');
  const { set: older } = await lab.runner.run('nightly');
  lab.to.present = false;
  lab.purge('tmb_1', { keep: true });
  assert.deepEqual(lab.runner.olderSets(), { count: 0, deleteBy: null, waitsForNewSet: false });
  await assert.rejects(lab.runner.run('nightly'), reasonIs('destination_missing'));
  lab.restart();
  lab.to.present = true;
  await lab.clock.advance(8 * DAY);
  const { set: fresh } = await lab.runner.run('nightly');
  assert.deepEqual(lab.sets(), [older, fresh]);
  // Outside the count of the days, like one that the owner kept by hand, and known from the disk alone.
  rmSync(join(lab.dir.root, 'backup-index.json'));
  lab.restart();
  await lab.runner.run('nightly');
  assert.deepEqual(
    lab.runner.sets().map((s) => s.kept),
    [['tmb_1'], null],
  );

  // On this set the owner thinks again, and the purge does not mark it a second time.
  await lab.runner.keep(older, false);
  await lab.runner.run('nightly');
  assert.ok(!lab.sets().includes(older));

  // Several sets of one second: the name of the last one says a later time than the purge that comes after it.
  const [next = ''] = lab.sets();
  assert.ok((readSetName(next)?.at ?? 0) > lab.clock.now());
  lab.purge('tmb_2', { keep: true });
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  lab.purge('tmb_3');
  assert.ok(lab.runner.stale().some((s) => s.name === next && s.kept !== null));
  await lab.clock.advance(8 * DAY);
  await lab.runner.run('nightly');
  assert.ok(!lab.sets().includes(next));
});

/** The sealed files that lie there, and those that the sets there name. */
async function storedAndNamed(lab: BackupLab): Promise<[string[], string[]]> {
  const named = new Set<string>();
  for (const name of lab.sets())
    for (const b of (await lab.open(name)).manifest.blobs) named.add(blobName(b.stored));
  return [(await lab.to.folder.list('blobs/')).map((f) => f.name).sort(), [...named].sort()];
}

test('sets.stale: a file that was sent for a set which was never finished goes with the next good one', async (t) => {
  const lab = await backupLab(t);
  await lab.say('a picture that stays', 2000);
  const picture = String(await lab.say('a picture that goes', 3000));
  watchFaults(async (p) => {
    if (p !== 'before_db_put') return;
    watchFaults(null);
    lab.purge('tmb_1');
    lab.store.tx((tx) => lab.blobs.dropRef(tx, picture));
    await lab.runner.stop();
  });
  await assert.rejects(lab.runner.run('nightly'), reasonIs('stopped'));
  await lab.runner.idle();
  assert.equal((await storedAndNamed(lab))[0].length, 2, 'both were sent');
  lab.restart();
  await lab.runner.run('nightly');
  const [stored, named] = await storedAndNamed(lab);
  assert.equal(named.length, 1);
  assert.deepEqual(stored, named);
});

test('sets.stale: what only a set named that somebody took off the disk goes too', async (t) => {
  const lab = await backupLab(t);
  await lab.say('a picture that stays', 2000);
  const picture = String(await lab.say('a picture that goes', 3000));
  const { set: first } = await lab.runner.run('nightly');
  lab.store.tx((tx) => lab.blobs.dropRef(tx, picture));
  rmSync(join(lab.to.root, 'sets', first), { recursive: true });
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  const [stored, named] = await storedAndNamed(lab);
  assert.equal(named.length, 1);
  assert.deepEqual(stored, named);
});

test('sets.stale: a blob goes with the last set that names it, and not while a manifest cannot be read', async (t) => {
  const lab = await backupLab(t);
  await lab.say('a picture', 3000);
  const { set: first } = await lab.runner.run('nightly');
  const [m1] = [(await lab.open(first)).manifest];
  // The purge takes the message and its file.
  lab.store.tx((tx) => lab.blobs.dropRef(tx, m1.blobs[0]!.plain));
  lab.purge('tmb_1');
  await lab.clock.advance(6 * DAY);
  await lab.edit({ path: 'bots/ada/SOUL.md', text: 'another\n' });
  await lab.runner.run('nightly');
  assert.equal(lab.sets().length, 2, 'before its day the old one stays');
  await lab.clock.advance(2 * DAY);
  await lab.runner.run('nightly');
  assert.ok(!lab.sets().includes(first));
  assert.deepEqual((await lab.to.folder.list('blobs/')).length, 0);
});

test('sets.stale: a manifest that nobody can read keeps every file, and stops no run', async (t) => {
  const lab = await backupLab(t);
  const picture = await lab.say('a second picture', 3000);
  const { set: second } = await lab.runner.run('nightly');
  lab.store.tx((tx) => lab.blobs.dropRef(tx, String(picture)));
  const bad = join(lab.to.root, 'sets', second, 'manifest.age');
  writeFileSync(bad, 'not a manifest');
  lab.restart();
  rmSync(join(lab.dir.root, 'backup-index.json'));
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  assert.equal((await lab.to.folder.list('blobs/')).length, 1);
});

test('purge.during_backup: a purge at each step leaves no set and no plain copy with the words', async (t) => {
  const points = ['snapshot', 'home_pack', 'blob_put', 'db_put', 'manifest_put'].flatMap((p) => [
    `before_${p}`,
    `after_${p}`,
  ]);
  const lab = await backupLab(t);
  await lab.say('nothing special', 2000);
  let seen = 0;
  for (const [i, point] of points.entries()) {
    await lab.say(`the word quince-${i}`, 2000);
    const before = lab.sets();
    watchFaults(async (p) => {
      if (p !== point) return;
      seen += 1;
      watchFaults(null);
      // As the ledger does it: the line first, then the run ends, and only then does anything go.
      lab.purge(`tmb_${i}`);
      const stopped = lab.runner.stop();
      await stopped;
      assert.deepEqual(plainFiles(lab.dir.root), [], point);
    });
    await assert.rejects(lab.runner.run('nightly'), reasonIs('stopped'), point);
    await lab.runner.idle();
    assert.deepEqual(lab.sets(), before, point);
    assert.deepEqual(plainFiles(lab.dir.root), [], point);
  }
  watchFaults(null);
  assert.equal(seen, points.length);
  await lab.runner.run('nightly');
  assert.equal(lab.sets().length, 1);
});

test('sets.stale: a set made while a purge is under way does not claim to know it', async (t) => {
  const lab = await backupLab(t);
  const [ONE, TWO] = [1, 2].map((n) => `tmb_${String(n).padStart(26, '0')}`) as [string, string];
  await lab.say('it is still here');
  lab.purge(ONE);
  const tombstone = (id: string): unknown =>
    lab.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO tombstones (id, kind, match, reason, mode, created_at) VALUES (?, 'item', '{}', '', 'purge', 0)`,
        )
        .run([id]),
    );
  const done = (id: string): unknown =>
    lab.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO memory_audit (id, op, target, origin, created_at) VALUES (?, 'purge_done', ?, 'owner', 0)`,
        )
        .run([`done ${id}`, id]),
    );
  tombstone(ONE);
  done(ONE);
  lab.purge(TWO);
  tombstone(TWO);
  const { set: during } = await lab.runner.run('nightly');
  assert.deepEqual((await lab.open(during)).manifest.purges, [ONE]);
  assert.equal(lab.runner.stale().length, 1);
  done(TWO);
  await lab.clock.advance(1000);
  const { set: after } = await lab.runner.run('nightly');
  assert.deepEqual((await lab.open(after)).manifest.purges, [ONE, TWO]);
  assert.deepEqual(lab.runner.stale(), []);
});

test('sets.stale: both vault purges finish immediately and only the older set expires', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the words are still in the message');
  const { set: before } = await lab.runner.run('nightly');
  const ids = ['vault_value', 'vault_item'].map((kind, n) => {
    const id = `tmb_${String(n + 1).padStart(26, '0')}`;
    lab.purge(id);
    lab.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO tombstones (id, kind, match, reason, mode, created_at) VALUES (?, ?, '{}', '', 'purge', 0)`,
        )
        .run([id, kind]),
    );
    return id;
  });
  assert.deepEqual(
    lab.runner.stale().map((s) => s.name),
    [before],
  );
  await lab.clock.advance(DAY);
  const { set: after } = await lab.runner.run('nightly');
  assert.deepEqual((await lab.open(after)).manifest.purges, ids);
  // The latest set already covers both purges.
  const { count, waitsForNewSet } = lab.runner.olderSets();
  assert.deepEqual([count, waitsForNewSet], [1, false]);
  // Removing the pin must leave the fresh set in place.
  await lab.runner.keep(after, true);
  await lab.runner.keep(after, false);
  assert.deepEqual(lab.sets(), [before, after]);
  lab.restart();
  await lab.clock.advance(STALE_MS);
  await lab.runner.run('nightly');
  assert.ok(!lab.sets().includes(before), 'the set that still had the words');
  assert.deepEqual(lab.runner.stale(), []);
});
