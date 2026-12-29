import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { TABLES } from '../../src/export/what.ts';
import { says } from '../support/loop-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { logOf, reads, systemDay, tries } from './day.ts';
import { MARKET, marketOf, pickerPage } from './samples.ts';

const OURS = ['systems', 'system_versions', 'system_runs', 'system_orders', 'system_marks', 'system_pages'];

test('backup.keep: a set brings back what is in force, its code, its runs and the book on paper', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const y = await systemDay(t, [reads(MARKET), tries(pickerPage()), says('Tap Keep.')], {
    backup: { root: disk, key: JSON.stringify(key) },
    sites: (web, now) =>
      web.set('example.com/market.json', () => {
        const at = now() - 60_000;
        const body = marketOf(new Date(at).toISOString().slice(0, 10), at, { AAA: 100, BBB: 150, SPY: 500 });
        return { type: 'application/json', body };
      }),
  });
  const { d: was } = y;
  assert.equal(
    await was.ask(await was.thread(), `Be my stock picker, from ${MARKET}`),
    'succeeded',
    logOf(was),
  );
  await was.phone.answer(y.notices('system_keep')[0]?.id ?? '', { action: 'other' });
  await y.noon();
  await y.morning(2);
  await y.morning(2);
  const tables = (d: WholeDaemon) =>
    OURS.map((table) => d.rows(`SELECT * FROM ${table} ORDER BY rowid`).map((r) => ({ ...r })));
  const before = tables(was);
  assert.ok(
    before.every((rows) => rows.length > 0),
    JSON.stringify(before.map((r) => r.length)),
  );
  const { system: seen } = await y.one('stock-picker');

  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.mac.call('daemon.backup_keep', { set, keep: true });
  await was.host.port('backupService').idle();
  await was.stop();

  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  assert.deepEqual(tables(d), before);
  assert.ok(existsSync(join(d.root, 'home/bots/primary/systems/stock-picker/src/pick.mjs')));
  const phone = await pairAgain(d, was.phone);
  const { system: now } = (await phone.call('GET', '/systems/primary/stock-picker')) as unknown as {
    system: typeof seen;
  };
  assert.deepEqual(
    [now.digest, now.book],
    [seen.digest, seen.book],
    'the book is the same to the last digit',
  );
  // Nothing of it starts by itself on a new Mac before the owner has let the daemon go on.
  assert.equal(d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running')").length, 0);
});

test('export: each table of the systems says what becomes of it', () => {
  for (const table of OURS) assert.ok(TABLES[table], table);
});
