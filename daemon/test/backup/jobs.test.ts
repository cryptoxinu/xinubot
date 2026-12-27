import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { FIRST_DRILL_MS, exportPubOf, noteDrill } from '../../src/backup/known.ts';
import { LossList, STEP, ownLosses } from '../../src/backup/loss-list.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { reasonOf, trouble } from '../../src/backup/destination.ts';
import { STALE_MS } from '../../src/backup/retention.ts';
import { metaOf, putMeta } from '../../src/backup/claim.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import { GB, backupLab, plainFiles } from '../support/backup-lab.ts';
import { DAY, HOUR, jobsOf } from '../support/jobs-lab.ts';

test('gate.first_account: each condition by itself, a key that changes, and a drill that never passed', async (t) => {
  const lab = await backupLab(t);
  const { b, tests } = jobsOf(lab);
  assert.equal(b.mayConnect(), 'restore_not_proven');
  assert.equal(b.status().state, 'not_configured');
  // The set is there and its test does not pass.
  tests.ok = false;
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  assert.equal(lab.sets().length, 1, 'the first set is made at once');
  assert.equal(tests.asked.length, 1, 'and tested');
  assert.equal(b.mayConnect(), 'restore_not_proven');
  tests.ok = true;
  await b.test();
  assert.equal(b.mayConnect(), null);

  const day = (n: number, at = lab.clock.now()): void =>
    lab.store.tx((tx) => putMeta(tx, 'restore_drill_due_at', at + n * DAY, at));
  day(7);
  await lab.clock.advance(6 * DAY);
  assert.equal(b.mayConnect(), null, 'a second account on day 6');
  await lab.clock.advance(2 * DAY);
  assert.equal(b.mayConnect(), 'drill_overdue');
  lab.store.tx((tx) => noteDrill(tx, lab.clock.now()));
  assert.equal(b.mayConnect(), null);
  await lab.clock.advance(100 * DAY);
  assert.equal(b.mayConnect(), null, 'after the first drill a late one only reminds');

  // Another key: nothing that was proven under the old one counts.
  tests.ok = false;
  b.configure({ label: 'Disk', fingerprint: '0123456789abcdef' });
  assert.equal(b.mayConnect(), 'restore_not_proven');
  const { drillDueAt, lastDrillAt, lastGoodAt } = b.status();
  assert.deepEqual([lastDrillAt, lastGoodAt], [undefined, undefined]);
  assert.equal(drillDueAt, lab.clock.now() + FIRST_DRILL_MS);
  await b.idle();
});

test('gate.first_account: when the only set goes on the word of the owner, nothing is proven until a new one is there', async (t) => {
  const lab = await backupLab(t);
  const { b, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  const [first = ''] = lab.sets();
  assert.deepEqual([b.status().state, b.mayConnect()], ['ok', null]);
  lab.purge('tmb_1');
  lab.free = 0;
  await b.keep(first, false);
  await b.idle();
  assert.deepEqual(lab.sets(), []);
  assert.deepEqual([b.status().state, b.status().lastGoodAt], ['failed', undefined]);
  assert.equal(b.mayConnect(), 'restore_not_proven');
  lab.free = 100 * GB;
  await hour();
  assert.equal(lab.sets().length, 1);
  assert.deepEqual([b.status().state, b.mayConnect()], ['ok', null]);
  // With room for it the next one is made at once, and one that is left counts as the last good one.
  lab.purge('tmb_2');
  await b.keep(lab.sets()[0] ?? '', false);
  await b.idle();
  assert.equal(lab.sets().length, 1);
  const [older] = lab.runner.sets();
  await lab.clock.advance(DAY);
  await b.run('nightly');
  lab.purge('tmb_3');
  await b.keep(lab.sets().at(-1) ?? '', false);
  assert.deepEqual([lab.sets(), b.status().lastGoodAt], [[older?.name], older?.at]);
});

test('gate.first_account: a set that went on the word of the owner proves nothing, also when its removal was cut', async (t) => {
  const lab = await backupLab(t);
  await lab.say('with a file', 500);
  const { b } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  const [only = ''] = lab.sets();
  assert.deepEqual([b.status().state, b.mayConnect()], ['ok', null]);
  lab.purge('tmb_1');
  const remove = lab.to.remove.bind(lab.to);
  lab.to.remove = (name) =>
    name.startsWith('blobs/') ? Promise.reject(trouble('destination_unreadable')) : remove(name);
  await assert.rejects(b.keep(only, false));
  assert.deepEqual(lab.sets(), []);

  // The program starts again before the next hour.
  await b.close();
  lab.restart();
  const later = jobsOf(lab);
  assert.deepEqual([later.b.status().state, later.b.status().lastGoodAt], ['late', undefined]);
  assert.equal(later.b.mayConnect(), 'restore_not_proven');
  lab.to.remove = remove;
  await later.hour();
  assert.equal(lab.sets().length, 1, 'a new one is due at once');
  assert.deepEqual([later.b.status().state, later.b.mayConnect()], ['ok', null]);
});

test('destination.missing: health says so within the hour, a notice comes after two nights, and its return is enough', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, health, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  assert.equal(b.status().state, 'ok');
  lab.to.present = false;
  await hour();
  assert.equal(b.status().state, 'destination_missing');
  assert.equal(b.status().destination, 'destination_missing');
  assert.deepEqual(health(), ['running', 'ok', 'destination_missing']);
  // A set there stays for as long as the disk is away, so no day is promised for its end.
  assert.equal(b.holding(0)?.isAway, true);
  await lab.clock.advance(40 * HOUR);
  await hour();
  assert.deepEqual(notices(), []);
  await lab.clock.advance(10 * HOUR);
  await hour();
  await hour();
  assert.deepEqual(notices(), ['backup_failed'], 'once');
  assert.equal(health().length, 3, 'and no word more while nothing changes');
  lab.to.present = true;
  await hour();
  assert.equal(b.status().state, 'ok');
  assert.equal(b.holding(0)?.isAway, undefined);
  assert.equal(lab.sets().length, 2);
  const calls = lab.to.calls.length;
  await hour();
  assert.equal(lab.to.calls.length, calls, 'nothing is due, so nothing is written');
});

test('backup.told: with the reason after two nights, again after seven days and then every fourteen', async (t) => {
  const lab = await backupLab(t);
  const { b, words, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  const good = lab.clock.now();
  lab.free = 0;
  const days: number[] = [];
  for (let day = 1; day <= 60; day++) {
    const before = words('backup_failed').length;
    await lab.clock.advance(good + day * DAY - lab.clock.now() - HOUR);
    await hour();
    if (words('backup_failed').length > before) days.push(day);
  }
  assert.deepEqual(days, [3, 7, 21, 35, 49]);
  for (const text of words('backup_failed'))
    assert.match(text, /The last good one is of \d+ \w+\. This Mac has too little free space/);
});

test('backup.told: a last good set in the future counts as none, and the owner hears of a disk that is away', async (t) => {
  const lab = await backupLab(t);
  const { b, words, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  lab.store.tx((tx) => putMeta(tx, 'backup_last_good_at', lab.clock.now() + 400 * DAY, 0));
  lab.to.present = false;
  await hour();
  assert.equal(b.status().state, 'destination_missing');
  assert.equal(words('backup_failed').length, 1);
  assert.doesNotMatch(words('backup_failed')[0] ?? '', /The last good one/);
  assert.match(words('backup_failed')[0] ?? '', /disk is not connected/);
  for (let day = 0; day < 30; day++) {
    await lab.clock.advance(DAY - HOUR);
    await hour();
  }
  assert.equal(words('backup_failed').length, 4, 'and after two, seven and twenty-one days');
  lab.to.present = true;
  await hour();
  assert.equal(b.status().state, 'ok');
});

test('claim.second_copy: a copy of this Mac stops writing, both say so, and the one that the owner chooses goes on', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, hour } = jobsOf(lab);
  lab.parts.twin = (at) => b.twinSeen(at);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  // The disk of the Mac is cloned here. From now on each of the two has a memory of its own.
  const wrote = (): string | null => lab.store.readTx((r) => metaOf(r, 'backup_wrote'));
  const as = (memory: string | null): void => lab.store.tx((tx) => putMeta(tx, 'backup_wrote', memory, 0));
  const clone = wrote();
  await lab.say('on the first');
  await lab.clock.advance(DAY);
  await b.run('nightly');
  const first = wrote();
  const sets = lab.sets();
  const calls = lab.to.calls.length;

  as(clone);
  await lab.say('on the second');
  await lab.clock.advance(HOUR);
  await assert.rejects(b.run('nightly'), { details: { reason: 'second_copy' } });
  await assert.rejects(b.copyLedger(), { details: { reason: 'second_copy' } });
  assert.deepEqual(lab.sets(), sets);
  assert.deepEqual(lab.to.calls.slice(calls), ['put claim.age'], 'its last word there, once');
  assert.equal(b.status().state, 'second_copy');
  assert.deepEqual(notices(), ['backup_second_copy']);

  as(first);
  await b.run('nightly');
  assert.equal(b.status().state, 'ok');
  await lab.clock.advance(DAY);
  await b.run('nightly');
  assert.deepEqual(notices(), ['backup_second_copy', 'backup_second_copy_there'], 'each once');
  const second = wrote();

  // The owner means the other one. Then it is the first that has to stop.
  as(clone);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  await hour();
  assert.equal(b.status().state, 'ok');
  as(second);
  await lab.say('once more on the first');
  await assert.rejects(b.run('nightly'), { details: { reason: 'second_copy' } });
});

test('claim.second_copy: a crash around a set does not make it look like that of another', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  await lab.runner.run('nightly');
  t.after(() => watchFaults(null));
  for (const at of ['before_manifest_put', 'after_manifest_put', 'before_verify', 'after_verify']) {
    await lab.say(at);
    await lab.clock.advance(DAY);
    let kept: string[] = [];
    watchFaults((point) => {
      if (point !== at) return;
      kept = lab.sets();
      // As after a kill: nothing is tidied up at the destination any more.
      lab.to.present = false;
      throw new Error('killed');
    });
    await assert.rejects(lab.runner.run('nightly'));
    watchFaults(null);
    lab.to.present = true;
    assert.deepEqual(lab.sets(), kept);
    lab.restart();
    await lab.say(`${at}, again`);
    await lab.runner.run('nightly');
  }
});

test('key.changed_in_a_run: what goes on under the old key ends, and counts for nothing', async (t) => {
  const lab = await backupLab(t);
  const { b } = jobsOf(lab);
  lab.configured();
  t.after(() => watchFaults(null));
  const other = await deriveBundle(randomBytes(32));
  for (const at of ['after_snapshot', 'before_db_put', 'before_verify']) {
    let done = false;
    watchFaults((point) => {
      if (point !== at || done) return;
      done = true;
      // Xinu Host puts the new key into the Keychain, and then says so.
      lab.parts.key = () => Promise.resolve(other);
      b.configure({ label: 'Disk', fingerprint: other.fingerprint });
    });
    await assert.rejects(b.run('nightly'), { details: { reason: 'stopped' } }, at);
    await b.idle();
    const { lastGoodAt, state } = b.status();
    assert.deepEqual([lastGoodAt, state], [undefined, 'failed'], at);
    watchFaults(null);
    lab.parts.key = () => Promise.resolve(lab.key);
    b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
    await b.idle();
    assert.equal(b.status().state, 'ok');
  }
});

test('a stop: what is on its way from the disk arrives before the folder is left empty, and a disk that hangs holds nobody up', async (t) => {
  for (const hangs of [false, true]) {
    const lab = await backupLab(t);
    const { b } = jobsOf(lab);
    lab.configured();
    await lab.say('one');
    const get = lab.to.get.bind(lab.to);
    const [asked, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    lab.to.get = async (name, to) => {
      asked.resolve();
      await answer.promise;
      return get(name, to);
    };
    b.begin('nightly');
    await asked.promise;
    let isOver = false;
    const closed = b.close().then(() => (isOver = true));
    if (hangs) while (!isOver) await lab.clock.advance(500);
    else answer.resolve();
    await closed;
    assert.deepEqual(plainFiles(lab.dir.root), []);
    answer.resolve();
    await b.idle();
    assert.deepEqual(plainFiles(lab.dir.root), []);
  }
});

test('a stop at each call of the disk leaves no file, also of a copy of the ledger, and nothing begins after it', async (t) => {
  for (const kind of ['copy', 'nightly'] as const)
    for (const when of ['before', 'after'] as const)
      for (let at = 1, isOver = false; !isOver; at += 1) {
        const about = `${kind}, ${when} call ${at}`;
        const lab = await backupLab(t);
        const { b } = jobsOf(lab);
        lab.configured();
        await lab.say('one');
        const [reached, held] = [Promise.withResolvers<boolean>(), Promise.withResolvers<void>()];
        let calls = 0;
        let isClosed = false;
        const left: string[] = [];
        const slow = async <T>(call: () => Promise<T>): Promise<T> => {
          const isIt = (calls += 1) === at;
          const wait = (): Promise<void> => {
            reached.resolve(true);
            return held.promise;
          };
          try {
            if (isIt && when === 'before') await wait();
            return await call();
          } finally {
            // The first reads of format.json and claim.age reject on a new disk. Count those replies too.
            if (isIt && when === 'after') await wait();
            if (isClosed) left.push(...plainFiles(lab.dir.root));
          }
        };
        const { to } = lab;
        const listedAfterClose: string[] = [];
        const list = to.list.bind(to);
        to.list = (prefix) => {
          if (isClosed) listedAfterClose.push(prefix);
          return list(prefix);
        };
        const [get, put] = [to.get.bind(to), to.put.bind(to)];
        to.get = (name, path) => slow(() => get(name, path));
        to.put = (name, path) => slow(() => put(name, path));
        const work = (kind === 'copy' ? b.copyLedger() : b.run('nightly')).then(
          () => 'done',
          (e: unknown) => reasonOf(e),
        );
        void work.then(() => reached.resolve(false));
        isOver = !(await reached.promise);
        if (isOver) {
          assert.equal(await work, 'done', about);
          assert.ok(at > 4, about);
          continue;
        }
        const closed = b.close().then(() => (isClosed = true));
        while (!isClosed) await lab.clock.advance(500);
        await closed;
        assert.deepEqual(plainFiles(lab.dir.root), [], about);
        held.resolve();
        // After the last call there is nothing left to stop.
        assert.match(String(await work), when === 'after' ? /^(stopped|done)$/ : /^stopped$/, about);
        await b.idle();
        assert.deepEqual(left, [], about);
        assert.deepEqual(plainFiles(lab.dir.root), [], about);
        assert.equal(calls, at, about);
        assert.deepEqual(listedAfterClose, [], about);
        await assert.rejects(b.copyLedger(), { details: { reason: 'stopped' } }, about);
      }
});

test('space.floors: a full disk on either side fails without harm, and a disk shared with the data is told once', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, hour } = jobsOf(lab);
  lab.to.sameVolumeAsData = true;
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  await hour();
  await hour();
  assert.deepEqual(notices(), ['backup_same_disk']);
  const sets = lab.sets();
  lab.to.freeBytes = 1024;
  await assert.rejects(b.run('nightly'));
  assert.equal(b.status().state, 'destination_full');
  lab.to.freeBytes = null;
  lab.free = 5 * GB;
  await hour();
  assert.equal(b.status().state, 'failed');
  assert.deepEqual(lab.sets(), sets);
  lab.free = 100 * GB;
  await hour();
  assert.equal(b.status().state, 'ok');
});

test('sets.stale: from the fifth day a new set is tried each hour, and the owner hears on the seventh', async (t) => {
  const lab = await backupLab(t);
  const { b, notices, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  lab.purge('tmb_1');
  const at = lab.clock.now();
  await hour();
  assert.equal(lab.sets().length, 1, 'not on the first day');
  assert.equal(b.olderSets().deleteBy, at + STALE_MS);
  lab.free = 0;
  await lab.clock.advance(5 * DAY);
  await hour();
  assert.equal(b.status().state, 'prune_pending');
  await lab.clock.advance(2 * DAY);
  await hour();
  assert.ok(notices().includes('backup_sets_stale'));
  assert.deepEqual(
    b.status().sets.map((s) => s.stale),
    [true],
  );
  lab.free = 100 * GB;
  await hour();
  assert.equal(b.status().state, 'ok');
  assert.deepEqual(
    b.status().sets.map((s) => s.stale),
    [false],
  );
});

test('purge.names_sets: a set of the same second counts, one from before the item does not, and none is no answer', async (t) => {
  const lab = await backupLab(t);
  const { b } = jobsOf(lab);
  assert.equal(b.holding(0), null);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  const at = b.status().sets[0]?.at ?? 0;
  const goBy = lab.clock.now() + STALE_MS;
  for (const since of [0, at, at + 999]) assert.deepEqual(b.holding(since), { sets: [at], goBy });
  assert.equal(b.holding(at + 1000), null);
});

test('a clock that was set back does not hold up the backups', async (t) => {
  const lab = await backupLab(t);
  const { b, hour } = jobsOf(lab);
  b.configure({ label: 'Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  lab.clock.set(-400 * DAY);
  assert.equal(b.status().state, 'late');
  await lab.say('after it');
  await hour();
  assert.equal(b.status().state, 'ok');
  assert.equal(lab.sets().length, 2);
});

test('loss.list: accounts, devices and the names of secrets, a suite once, and never a value', async (t) => {
  const lab = await backupLab(t);
  const row = (n: number, kind: string, label: string, config: JsonObject): void =>
    lab.store.tx((tx) => {
      const id = `acc_${String(n).padStart(26, '0')}`;
      const sql = `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
        VALUES (?, 'work', ?, ?, 'ok', 0, 1, 1, 1, ?, 0)`;
      tx.prepare(sql).run([id, kind, label, JSON.stringify(config)]);
    });
  const suite = `acc_${'1'.padStart(26, '0')}`;
  row(1, 'suite', 'A suite', { connection: {} });
  row(2, 'mail', 'Mail of the suite', { connection: { suite } });
  row(3, 'telegram', 'A bot', {});
  row(4, 'provider', 'A model', { provider: { keyName: 'provider.fake' }, note: 'canary-value' });
  row(5, 'apple_notes', 'Notes', {});
  // A public service: the owner has no login there that could be ended.
  row(6, 'site', 'Weather', { connection: {} });
  const list = new LossList();
  list.source(() => ownLosses(lab.store));
  list.source(() => [{ step: 8, kind: 'vendor', name: 'A vendor', where: 'its console' }]);
  assert.deepEqual(
    list.list().map((l) => [l.step, l.kind, l.name]),
    [
      [4, 'suite', 'A suite'],
      [5, 'telegram', 'A bot'],
      [6, 'provider', 'A model (kept here as provider.fake)'],
      [8, 'vendor', 'A vendor'],
    ],
  );
  assert.ok(!JSON.stringify(list.list()).includes('canary'));
});

test('loss.list: the printed page has every step of the list under its number', () => {
  const page = readFileSync(
    join(import.meta.dirname, '../../../docs/operations/loss-export-retirement.md'),
    'utf8',
  );
  const [, list = ''] = /## 2\. The Mac that runs([^]*?)\n## 3\./.exec(page) ?? [];
  const steps = [...list.matchAll(/^(\d)\. \*\*(.+?)\.\*\*/gm)].map(([, n, what]) => [Number(n), what]);
  const names: Record<keyof typeof STEP, string> = {
    ...{ host: 'The Mac', relay: 'The relay', web_session: 'Web sign-ins', suite: 'Suites' },
    ...{ account: 'Other accounts', key: 'Keys', vault: 'Logins in the vault' },
    ...{ vendor: 'Vendors and other Macs', node: 'Vendors and other Macs', device: 'Your devices' },
  };
  const wanted = new Map(Object.entries(STEP).map(([kind, n]) => [n, names[kind as keyof typeof STEP]]));
  assert.deepEqual(steps, [...wanted]);
});

test('backup.told: each choice of a place, a new key and a switch turned off are on every device at once', async (t) => {
  const lab = await backupLab(t);
  const { b, words } = jobsOf(lab);
  b.configure({ label: 'Red Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  assert.match(words('backup_place')[0] ?? '', /^Backups go to “Red Disk” from now on\. If you did not/);
  // The same place once more is a choice too: it may be another disk of this name.
  b.configure({ label: 'Red Disk', fingerprint: lab.key.fingerprint });
  await b.idle();
  assert.equal(words('backup_place').length, 2);
  b.configure({ label: 'Blue Disk', fingerprint: '0123456789abcdef' });
  assert.match(words('backup_place').at(-1) ?? '', /“Blue Disk” from now on, and only your new recovery key/);
  await b.idle();
  b.configure({ label: 'Red Disk', fingerprint: lab.key.fingerprint });
  await b.idle();

  const stat = lab.to.stat.bind(lab.to);
  lab.to.stat = () =>
    Promise.reject(new XinuError('permission_missing', 'backup is switched off', { reason: 'switched_off' }));
  await lab.clock.advance(HOUR);
  for (let look = 0; look < 2; look++) await b.housekeeping();
  assert.equal(words('backup_off').length, 1, 'at once, and once');
  assert.equal(b.status().state, 'failed');
  assert.match(b.status().reason ?? '', /turned off/);
  lab.to.stat = stat;
  await b.housekeeping();
  await b.idle();
  assert.equal(b.status().reason, undefined);
});

test('export.recovery_pub: a run notes the second lock of an export, which goes with the key', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  assert.equal(
    lab.store.readTx((r) => exportPubOf(r)),
    null,
  );
  await lab.runner.run('nightly');
  assert.equal(
    lab.store.readTx((r) => exportPubOf(r)),
    lab.key.exportPub,
  );
});
