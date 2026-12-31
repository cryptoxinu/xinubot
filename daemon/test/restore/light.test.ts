import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { plainFiles } from '../support/backup-lab.ts';
import { until } from '../support/model-lab.ts';
import { rested, says } from '../support/used-daemon.ts';
import { tempRoot, typed } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** A daemon with 30 files in one message, and a first set that has been tested. */
async function withFiles(t: TestContext) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, [says('Thank you.')], { backup: { root: disk, key: JSON.stringify(key) } });
  const files: Json[] = [];
  for (let i = 0; i < 30; i++) {
    const bytes = Buffer.from(`file ${i}`);
    await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), { headers: { 'content-type': 'text/plain' } });
    const about = { type: 'attachment', name: `${i}.txt`, mediaType: 'text/plain', inputKind: 'attached' };
    files.push({ ...about, blob: sha256Hex(bytes), size: bytes.length });
  }
  for (let i = 0; i < 30; i += 10) {
    const blocks = [...typed('Keep these'), ...files.slice(i, i + 10)] as unknown as Json;
    await d.phone.change('POST', `/threads/${await d.thread()}/messages`, { blocks });
  }
  // The last that write at their start: their prices.
  for (const name of ['web', 'x']) await d.host.need(name);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();
  // The modules begin spread over the first minute, and one of them looks once for a Mac of its own. That is no part of what
  // is counted here, so it begins now and is over before.
  assert.equal(await d.host.need('mac'), 'ready');
  await until('the look for its own Mac', () => d.mac.calls.some((c) => c.method === 'vm.precheck'));
  return { d, disk };
}
/** Every row but those that note the test itself, or when the daemon beside it last did its own work of each minute. */
const allRows = (d: WholeDaemon): Record<string, unknown[]> =>
  Object.fromEntries(
    d
      .rows(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('meta', 'audit_log', 'owner_state', 'system_jobs') ORDER BY 1",
      )
      .map(({ name }) => [String(name), d.rows(`SELECT * FROM "${String(name)}"`)]),
  );

test('restore_test.isolated: the test runs the whole restore on a copy, which is gone after it, and touches nothing here', async (t) => {
  const { d, disk } = await withFiles(t);
  assert.ok(d.lines.some((l) => l.includes('backup.done')));
  const tests = d.host.port('restoreService');
  const there = readdirSync(disk, { recursive: true }).sort();
  const before = [allRows(d), d.store.head().epoch];
  const seen = d.mac.calls.length;
  // When each file was opened last: the next test takes those whose turn it is.
  const read = (): number[] => {
    const index = readFileSync(join(d.root, 'backup-index.json'), 'utf8');
    const { blobs } = JSON.parse(index) as { blobs: Record<string, [string, number, number]> };
    return Object.values(blobs).map(([, , at]) => at);
  };
  const newer = (than: number): number => read().filter((at) => at > than).length;
  const since = [Math.max(...read())];
  const light = await tests.test('light');
  assert.equal(newer(since[0] ?? 0), 20);
  since.push(Math.max(...read()));
  await tests.test('light');
  assert.equal(new Set(read()).size, 2, 'the second takes the others first');
  assert.ok(Math.min(...read()) > (since[0] ?? 0));
  since.push(Math.max(...read()));
  const drill = await tests.test('drill');
  assert.equal(newer(since[2] ?? 0), read().length);
  assert.deepEqual([allRows(d), d.store.head().epoch], before);
  assert.deepEqual(readdirSync(disk, { recursive: true }).sort(), there);
  // The daemon itself asks after the health of the Mac each minute, however long the test takes.
  const asked = d.mac.calls
    .slice(seen)
    .map((c) => c.method)
    .filter((m) => m !== 'system.health');
  assert.ok(
    asked.every((m) => ['backup.stat', 'backup.list', 'backup.get', 'system.secret_get'].includes(m)),
    asked.join(),
  );
  assert.deepEqual(plainFiles(d.root), []);
  assert.deepEqual(
    d.rows("SELECT value FROM meta WHERE key IN ('restored_from', 'paused') AND value <> '0'"),
    [],
  );

  // They differ in the files that were opened, and in nothing else.
  const opened = (r: typeof light): string | undefined => r.checks.find((c) => c.name === 'blobs')?.detail;
  assert.match(opened(light) ?? '', /^20 of 3\d opened$/);
  assert.match(opened(drill) ?? '', /^(3\d) of \1 opened$/);
  const same = (r: typeof light): object => ({
    ...{ ...r, epoch: 0, installId: '' },
    checks: r.checks.map((c) => [c.name, c.ok]),
  });
  assert.deepEqual(same(light), same(drill));
  const backups = d.host.port('backupService');
  const s = backups.status();
  assert.ok(s.lastDrillAt !== undefined && s.drillDueAt === s.lastDrillAt + 90 * 24 * 60 * 60 * 1000);

  // The owner begins it at Xinu Host. While it goes on that is said, and a second one is not begun.
  assert.deepEqual(await d.mac.call('daemon.restore_drill', {}), { ok: true });
  assert.equal(backups.status().state, 'running');
  await assert.rejects(d.mac.call('daemon.restore_drill', {}), /under way/);
  await backups.idle();
  const after = backups.status();
  assert.ok((after.lastDrillAt ?? 0) > s.lastDrillAt && after.state === 'ok');
  await assert.rejects(d.mac.call('daemon.restore_drill', { set: 'none' }), { code: 'not_found' });
});

test('restore_test: a set that does not open again is told, and a purge ends a test at once', async (t) => {
  const { d, disk } = await withFiles(t);
  const backups = d.host.port('backupService');
  const [set = ''] = backups.status().sets.map((x) => x.name);
  // Halted in the middle: no plain copy is left when it resolves.
  const running = d.host.port('restoreService').test('drill');
  const ended = assert.rejects(running, { details: { reason: 'stopped' } });
  while (plainFiles(d.root).length === 0) await new Promise((resolve) => setImmediate(resolve));
  await backups.halt();
  assert.deepEqual(plainFiles(d.root), []);
  await ended;
  assert.deepEqual(plainFiles(d.root), []);

  const path = join(disk, 'sets', set, 'db.age');
  const bytes = readFileSync(path);
  bytes[bytes.length - 200] = (bytes.at(-200) ?? 0) ^ 1;
  writeFileSync(path, bytes);
  assert.equal(await backups.test(), false);
  const [told] = d.rows(
    "SELECT body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'restore_test_failed'",
  );
  assert.ok(told !== undefined);
  rmSync(join(disk, 'format.json'));
  assert.equal(await backups.test(), false);
  assert.deepEqual(plainFiles(d.root), []);
});
