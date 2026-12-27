import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { newMac } from '../support/new-mac.ts';
import { tempStore } from '../support/temp-store.ts';
import { tryRestore } from '../support/used-daemon.ts';
import {
  FILES,
  QUIET_MS,
  ROWS,
  WATCH,
  fillYear,
  idler,
  loopsIn,
  mb,
  seconds,
  sizeOf,
} from '../support/year-of-use.ts';

/** The gate of the lane. */
const LONGEST_RUN_MS = 10 * 60_000;
/** No answer waits longer than this for the backup. By the time of the thread, so a busy computer changes nothing. */
const LONGEST_WORK_MS = 100;

/** By the clock, on a computer that is quiet: one where a process that does nothing is never away for as long as this. */
const LONGEST_PAUSE_MS = 250;

/** The figures are a guide, and stand in the report of the run. Only the time of the gate is a limit. */
test('backup.size: a year of use goes out and comes back, and the daemon answers meanwhile', async (t) => {
  const s = tempStore(t);
  await fillYear(s, s.thread());
  const disk = join(dirname(s.dir.root), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  t.diagnostic(`database ${mb(statSync(s.dir.database).size)}, ${ROWS} messages, ${FILES} files`);
  t.diagnostic(`files ${mb(sizeOf(s.dir.blobs))}`);

  const d = await startDaemon(t, {
    data: s.dir.root,
    helper: {
      fixtures: {},
      secrets: { 'backup.key': JSON.stringify(key) },
      backup: { root: disk, data: s.dir.root },
    },
    env: { NODE_OPTIONS: `--import=${WATCH}` },
  });
  while (!d.lines().some((l) => l.includes('"step":"work"'))) await setTimeout(20);
  // What the start itself does is over.
  await setTimeout(1000);
  const idle = idler(t);
  const from = d.lines().length;
  const asked = performance.now();
  await d.helper.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  let slowest = 0;
  let now;
  do {
    await setTimeout(10);
    const at = performance.now();
    now = await d.helper.call('daemon.backup_status', {});
    slowest = Math.max(slowest, performance.now() - at);
  } while (now.state === 'running');
  const ms = performance.now() - asked;
  assert.equal(now.state, 'ok', JSON.stringify(now));
  // The modules start one after another in the first minute. What that takes is not the backup.
  const during = loopsIn(
    d
      .lines()
      .slice(from)
      .filter((_, n, all) => !all[n - 1]?.includes('module.ready')),
  );
  const longest = (what: 'longestMs' | 'workMs'): number => Math.max(...during.map((l) => l[what]));
  t.diagnostic(`backup ${seconds(ms)}, slowest answer ${Math.round(slowest)} ms`);
  t.diagnostic(`longest pause ${longest('longestMs')} ms, longest work in one go ${longest('workMs')} ms`);
  assert.ok(ms < LONGEST_RUN_MS);
  assert.ok(longest('workMs') < LONGEST_WORK_MS);
  const idlest = Math.max(...idle().map((l) => l.longestMs));
  t.diagnostic(`meanwhile a process that does nothing was away for up to ${idlest} ms`);
  if (idlest < QUIET_MS)
    assert.ok(longest('longestMs') < LONGEST_PAUSE_MS, 'also with its waits for the disk');
  const set = now.sets[0]?.name ?? '';
  t.diagnostic(`at the destination ${mb(sizeOf(disk))}`);
  d.child.kill('SIGTERM');
  await d.ended;

  const mac = newMac(t, { disk, key, set });
  const began = performance.now();
  const { status } = await tryRestore(t, mac);
  t.diagnostic(`restore ${seconds(performance.now() - began)}`);
  assert.ok(status?.report);
});
