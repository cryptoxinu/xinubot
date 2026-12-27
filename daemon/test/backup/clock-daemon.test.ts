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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
// Sunday in the host's zone. After a rollback the weekly restore test falls just before the first hourly look.
const SUNDAY = Date.parse('2026-12-27T02:50:00');

for (const [what, off] of [
  ['a year ahead', YEAR],
  ['a year behind', -YEAR],
] as const)
  test(`clock.put_right: a clock that was ${what} is put right while the daemon runs, and all jobs go on by the right one`, async (t) => {
    const disk = join(dirname(tempRoot(t)), 'disk');
    mkdirSync(disk);
    const key = await deriveBundle(randomBytes(32));
    const d = await wholeDaemon(t, [says('Hello.')], {
      clockOff: SUNDAY + off - Date.now(),
      backup: { root: disk, key: JSON.stringify(key) },
    });
    const backups = d.host.port('backupService');
    await d.ask(await d.thread(), 'Hello');
    await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    await rested(d);
    await backups.idle();
    const first = (await rested(d)).lastGoodAt ?? 0;
    assert.ok(Math.abs(first - (SUNDAY + off)) < HOUR);
    // Those of a few minutes keep their due time in memory; `jobs.registry` puts the clock right for them.
    const jobs = (): { name: string; due: number }[] =>
      d
        .rows("SELECT name, next_due_at FROM system_jobs WHERE schedule NOT GLOB 'every@[0-9]m'")
        .map((r) => ({ name: String(r['name']), due: Number(r['next_due_at']) }));
    assert.ok(jobs().length > 5);

    d.setClock(-off);
    const advance = async (ms: number): Promise<void> => {
      await d.waited(ms);
      // Before reconciliation, a due time a year ahead also looks like a job at rest.
      await until('the jobs rest by the right clock', () => {
        const now = d.host.clock.now();
        return jobs().every((j) => j.due > now && j.due <= now + 8 * DAY);
      });
      await backups.idle();
    };
    await advance(HOUR + 1000);
    // At 04:30 the restore test takes the destination. Let it finish before the 04:50 look, which
    // leaves a busy destination alone until the following hour.
    await advance(45 * MINUTE);
    if (off > 0) {
      const { lastTestAt = 0 } = backups.status();
      assert.ok(lastTestAt >= SUNDAY + HOUR && lastTestAt <= d.host.clock.now(), 'the weekly restore ran');
    }
    await advance(15 * MINUTE + 1000);
    const now = d.host.clock.now();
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
    for (let n = 0; n < 26; n++) await advance(HOUR + 1000);
    assert.ok((backups.status().lastGoodAt ?? 0) > last);
  });
