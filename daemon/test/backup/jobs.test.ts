import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthChanged, JsonObject } from '@xinu/proto';
import { type BackupsParts, Backups } from '../../src/backup/jobs.ts';
import { FIRST_DRILL_MS, noteDrill, noteTested, placeOf } from '../../src/backup/known.ts';
import { LossList, ownLosses } from '../../src/backup/loss-list.ts';
import { STALE_MS } from '../../src/backup/retention.ts';
import { putMeta } from '../../src/backup/claim.ts';
import { type BackupLab, GB, backupLab } from '../support/backup-lab.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Jobs {
  b: Backups;
  /** Every test that was asked for, and what it says. */
  tests: { asked: (string | undefined)[]; ok: boolean };
  notices: () => string[];
  health: (component?: string) => string[];
  hour: () => Promise<void>;
}
function jobsOf(lab: BackupLab, more: Partial<BackupsParts> = {}): Jobs {
  const tests: Jobs['tests'] = { asked: [], ok: true };
  const b = new Backups({
    ...{ clock: lab.clock, log: lab.log, store: () => lab.store, audit: () => lab.audit, runner: lab.runner },
    destination: () => (lab.store.readTx((r) => placeOf(r)) === null ? null : lab.to),
    test: () => (set) => {
      tests.asked.push(set);
      const name = lab.runner.newestGood()?.name ?? '';
      if (tests.ok) lab.store.tx((tx) => noteTested(tx, name, lab.clock.now()));
      return Promise.resolve({ set: name, ok: tests.ok });
    },
    ledger: () => 'ok',
    ...more,
  });
  const all = (sql: string): Record<string, unknown>[] => lab.store.readTx((r) => r.prepare(sql).all());
  return {
    ...{ b, tests },
    notices: () =>
      all("SELECT json_extract(body, '$.code') AS c FROM cards WHERE kind = 'notice' ORDER BY rowid").map(
        (c) => String(c['c']),
      ),
    health: (component = 'backup') =>
      all("SELECT payload FROM events WHERE type = 'health.changed' ORDER BY seq")
        .map((e) => JSON.parse(String(e['payload'])) as HealthChanged)
        .filter((p) => p.component === component)
        .map((p) => p.state),
    async hour() {
      await lab.clock.advance(HOUR);
      await b.housekeeping();
      await b.idle();
    },
  };
}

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
  assert.equal(lab.sets().length, 2);
  const calls = lab.to.calls.length;
  await hour();
  assert.equal(lab.to.calls.length, calls, 'nothing is due, so nothing is written');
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
