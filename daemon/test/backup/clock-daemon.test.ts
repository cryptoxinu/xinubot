import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested, says } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;

for (const [what, off] of [
  ['a year ahead', YEAR],
  ['a year behind', -YEAR],
] as const)
  test(`clock.put_right: a clock that was ${what} is put right while the daemon runs, and all jobs go on by the right one`, async (t) => {
    const disk = join(dirname(tempRoot(t)), 'disk');
    mkdirSync(disk);
    const key = await deriveBundle(randomBytes(32));
    const d = await wholeDaemon(t, [says('Hello.')], {
      ...{ clockOff: off, backup: { root: disk, key: JSON.stringify(key) } },
    });
    const backups = d.host.port('backupService');
    await d.ask(await d.thread(), 'Hello');
    await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    await rested(d);
    await backups.idle();
    const first = (await rested(d)).lastGoodAt ?? 0;
    assert.ok(Math.abs(first - (Date.now() + off)) < HOUR);
    // Those of a few minutes keep their due time in memory; `jobs.registry` puts the clock right for them.
    const jobs = (): { name: string; due: number }[] =>
      d
        .rows("SELECT name, next_due_at FROM system_jobs WHERE schedule NOT GLOB 'every@[0-9]m'")
        .map((r) => ({ name: String(r['name']), due: Number(r['next_due_at']) }));
    assert.ok(jobs().length > 5);

    d.setClock(-off);
    // Within the hour every job is counted anew, and the hourly look at the backups finds that the age of the last one
    // is not known, or a year, and makes a new one.
    let passed = 0;
    const hour = async (): Promise<void> => {
      passed += HOUR + 1000;
      await d.waited(HOUR + 1000);
      await until('the jobs rest', () => jobs().every((j) => j.due > Date.now() + passed));
      await backups.idle();
    };
    await hour();
    await hour();
    const now = Date.now() + passed;
    await until('a backup by the right clock', () => {
      const { lastGoodAt = 0, state } = backups.status();
      return state !== 'running' && Math.abs(lastGoodAt - now) < 2 * HOUR;
    });
    await backups.idle();
    // Every job is due within its own time from now on, the weekly ones too.
    assert.deepEqual(
      jobs().filter((j) => j.due > now + 8 * DAY),
      [],
    );
    assert.equal(backups.status().state, 'ok');

    // And it goes on: a day later there is a newer one.
    const last = backups.status().lastGoodAt ?? 0;
    for (let n = 0; n < 26; n++) await hour();
    assert.ok((backups.status().lastGoodAt ?? 0) > last);
  });
