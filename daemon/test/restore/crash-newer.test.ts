import assert from 'node:assert/strict';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { inLanes } from '../support/fault-harness.ts';
import { type NewMac, newMac } from '../support/new-mac.ts';
import { endOf } from '../support/restore-crash.ts';
import { tempRoot } from '../support/temp-store.ts';
import { copyOf, tryRestore, usedDaemon } from '../support/used-daemon.ts';

test('restore.crash_matrix: killed inside and between the migrations of a newer build, it ends in the same state', async (t) => {
  const release = join(dirname(tempRoot(t)), 'release');
  const [{ key, disk, set }] = await Promise.all([
    usedDaemon(t),
    buildBundles({ kind: 'development', outDir: release }),
  ]);
  // A number may be missing, so the files are not counted.
  const was = Math.max(...readdirSync(join(release, 'migrations')).map((f) => Number(f.slice(0, 4))));
  for (const [n, name] of ['one', 'two'].entries())
    writeFileSync(
      join(release, 'migrations', `${String(was + n + 1).padStart(4, '0')}_${name}.sql`),
      `ALTER TABLE threads ADD COLUMN of_${name} TEXT; UPDATE threads SET of_${name} = title;`,
    );
  const main = join(release, 'xinud.mjs');
  const first = newMac(t, { disk, key, set });
  const parent = join(dirname(tempRoot(t)), 'cases');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  // The program is compiled once for all the starts.
  const env = { NODE_COMPILE_CACHE: join(parent, 'compiled') };
  const ended = async (mac: NewMac, what: string): Promise<Record<string, unknown>> => {
    const { status, lines } = await tryRestore(t, mac, env, main);
    assert.ok(status !== null, `${what}: ${lines.slice(-4).join('\n')}`);
    const db = new DatabaseSync(join(mac.root, 'xinu.db'), { readOnly: true });
    try {
      const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
      assert.equal(version?.['value'], String(was + 2), what);
      const thread = db.prepare('SELECT count(*) AS n FROM threads WHERE of_two = title').get();
      assert.equal(thread?.['n'], 1, what);
    } finally {
      db.close();
    }
    return endOf(mac, status.report);
  };
  const wanted = await ended(copyOf(first, disk, join(parent, 'whole')).mac, 'whole');
  const cases = ['migration_run:1', 'migration_done:1', 'migration_run:2', 'migration_done:2'];
  await inLanes(2, cases, async (fault) => {
    const { mac } = copyOf(first, disk, join(parent, String(cases.indexOf(fault))));
    const killed = await tryRestore(t, mac, { ...env, XINU_FAULT: fault }, main);
    assert.equal(killed.signal, 'SIGKILL', fault);
    assert.ok(!killed.lines.some((l) => l.includes('"step":"serve"')), fault);
    assert.deepEqual(await ended(mac, fault), wanted, fault);
  });
});
