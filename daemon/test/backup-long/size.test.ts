import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { openOf } from '../../src/store/index.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { newMac } from '../support/new-mac.ts';
import { type TempStore, NO_LABELS, tempStore, typed } from '../support/temp-store.ts';
import { tryRestore } from '../support/used-daemon.ts';

const FILES = 2000;
const FILE_BYTES = 512 * 1024;
const ROWS = 200_000;
/** The gate of the lane. */
const LONGEST_RUN_MS = 10 * 60_000;
/** No answer waits longer than this for the backup. By the time of the thread, so a busy computer changes nothing. */
const LONGEST_WORK_MS = 100;

/** Messages of a few hundred letters with their index, and files of random bytes that messages name. */
async function fill(s: TempStore): Promise<void> {
  const thread = s.thread();
  const files: string[] = [];
  for (let n = 0; n < FILES; n++) {
    const bytes = randomBytes(FILE_BYTES);
    const { sha256 } = await s.blobs.put(
      (async function* () {
        yield await Promise.resolve(bytes);
      })(),
      { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: FILE_BYTES },
    );
    files.push(sha256);
  }
  s.store.tx((t) => {
    for (const sha of files) s.blobs.addRef(t, sha);
    const { db } = openOf(t);
    const add = db.prepare(
      `INSERT INTO messages (id, thread_id, role, blocks, source, origin, created_at)
       VALUES (?, ?, 'owner', ?, 'owner', 'owner', ?)`,
    );
    const index = db.prepare('INSERT INTO messages_fts (id, text) VALUES (?, ?)');
    for (let n = 0; n < ROWS; n++) {
      const id = `msg_${String(n).padStart(26, '0')}`;
      const text = `${n} ${randomBytes(120)
        .toString('hex')
        .replaceAll(/(.{7})/g, '$1 ')}`;
      const blob = files[n];
      const file = { type: 'attachment', blob, mediaType: 'image/png', name: 'a.png', size: FILE_BYTES };
      const blocks = [...typed(text), ...(blob === undefined ? [] : [{ ...file, inputKind: 'attached' }])];
      add.run([id, thread, JSON.stringify(blocks), n]);
      index.run([id, text]);
    }
  });
  s.close();
}
const sizeOf = (folder: string): number =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .reduce((n, f) => n + statSync(join(f.parentPath, f.name)).size, 0);
const mb = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** The figures are a guide, and stand in the report of the run. Only the time of the gate is a limit. */
test('backup.size: a year of use goes out and comes back, and the daemon answers meanwhile', async (t) => {
  const s = tempStore(t);
  await fill(s);
  const disk = join(dirname(s.dir.root), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  t.diagnostic(`database ${mb(statSync(s.dir.database).size)}, ${ROWS} messages, ${FILES} files`);
  t.diagnostic(`files ${mb(sizeOf(s.dir.blobs))}`);

  const watch = new URL('../support/loop-watch.ts', import.meta.url).href;
  const d = await startDaemon(t, {
    data: s.dir.root,
    helper: {
      fixtures: {},
      secrets: { 'backup.key': JSON.stringify(key) },
      backup: { root: disk, data: s.dir.root },
    },
    env: { NODE_OPTIONS: `--import=${watch}` },
  });
  while (!d.lines().some((l) => l.includes('"step":"work"'))) await setTimeout(20);
  // What the start itself does is over.
  await setTimeout(1000);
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
  const during = d
    .lines()
    .slice(from)
    .filter((l, n, all) => l.startsWith('{"event":"loop"') && !all[n - 1]?.includes('module.ready'))
    .map((l) => JSON.parse(l) as { longestMs: number; workMs: number });
  const longest = (what: 'longestMs' | 'workMs'): number => Math.max(...during.map((l) => l[what]));
  t.diagnostic(`backup ${seconds(ms)}, slowest answer ${Math.round(slowest)} ms`);
  t.diagnostic(`longest pause ${longest('longestMs')} ms, longest work in one go ${longest('workMs')} ms`);
  assert.ok(ms < LONGEST_RUN_MS);
  assert.ok(longest('workMs') < LONGEST_WORK_MS);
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
