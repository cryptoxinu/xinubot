import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildBundles } from '../../../tools/src/build.ts';
import { faultPoints } from '../../src/engine/fault.ts';
import '../../src/restore/journal.ts';
import { openSet, plainFiles, setsIn } from '../support/backup-lab.ts';
import { inLanes } from '../support/fault-harness.ts';
import { type NewMac, newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { copyOf, tryRestore, usedDaemon } from '../support/used-daemon.ts';

/** What a finished restore leaves, without what differs from one restore to the next. */
function endOf(mac: NewMac, report: Record<string, unknown>): Record<string, unknown> {
  const db = new DatabaseSync(join(mac.root, 'xinu.db'), { readOnly: true });
  try {
    const all = (sql: string): unknown[] =>
      db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r).join(' '));
    const [epoch] = all("SELECT value FROM meta WHERE key = 'epoch'");
    assert.equal(epoch, String(report['epoch']));
    return {
      report: { ...report, epoch: 0, installId: '' },
      restores: all("SELECT json_array_length(value) FROM meta WHERE key = 'restored_from'"),
      audit: all("SELECT kind, count(*) FROM audit_log WHERE kind = 'restore' GROUP BY kind"),
      paused: all("SELECT value FROM meta WHERE key = 'paused'"),
      told: all("SELECT count(*) FROM events WHERE type = 'system.paused'"),
      notices: all(
        "SELECT json_extract(body, '$.code') FROM cards WHERE kind = 'notice' AND state = 'open' ORDER BY 1",
      ),
      cards: all("SELECT id, kind, state FROM cards WHERE kind <> 'notice' ORDER BY id"),
      actions: all('SELECT id, state, state_reason FROM actions ORDER BY id'),
      runs: all('SELECT id, state FROM runs ORDER BY id'),
      devices: all('SELECT id, state FROM devices ORDER BY id'),
      keys: all('SELECT key_id, state, retired_why FROM approval_keys ORDER BY key_id'),
      messages: all('SELECT id, blocks FROM messages ORDER BY id'),
      blobs: readdirSync(join(mac.root, 'blobs')).sort(),
      ledger: readFileSync(join(mac.root, 'ledger', 'revocations.jsonl'), 'utf8'),
      home: readdirSync(join(mac.root, 'home')).sort(),
      left: [
        ...plainFiles(mac.root),
        ...readdirSync(join(mac.root, 'restore', 'staging')),
        ...readdirSync(join(mac.root, 'restore')).filter((f) => f !== 'staging' && f !== 'report.json'),
      ],
    };
  } finally {
    db.close();
  }
}

test('restore.crash_matrix: killed before and after each step and between any two files, it ends in the same state', async (t) => {
  const { key, disk, set } = await usedDaemon(t);
  const first = newMac(t, { disk, key, set });
  const parent = join(dirname(tempRoot(t)), 'cases');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  // The program is compiled once for all the starts.
  const env = { NODE_COMPILE_CACHE: join(parent, 'compiled') };
  let n = 0;
  const begin = () => copyOf(first, disk, join(parent, String((n += 1))));

  const whole = begin();
  const done = await tryRestore(t, whole.mac, env);
  assert.ok(done.status !== null, done.lines.slice(-6).join('\n'));
  assert.equal(done.status.state, 'awaiting_owner');
  const wanted = endOf(whole.mac, done.status.report);
  assert.deepEqual([wanted['restores'], wanted['audit'], wanted['left']], [['1'], ['restore 1'], []]);
  // A restore into a folder that lies deeper: the link stays off there, and nothing else is different.
  const far = copyOf(first, disk, join(parent, 'x'.repeat(100)));
  const there = await tryRestore(t, far.mac, env);
  assert.ok(there.status !== null, there.lines.slice(-6).join('\n'));
  assert.deepEqual(endOf(far.mac, there.status.report), wanted, 'a long path');
  const blobs = readdirSync(join(whole.mac.root, 'blobs')).length;
  assert.ok(blobs >= 1);

  const points = faultPoints().filter((p) => /^(before|after)_restore_/.test(p));
  assert.equal(points.length, 16);
  const cases = points.flatMap((p) =>
    // The database, home/, each blob and the ledger go into place one by one.
    Array.from({ length: p.endsWith('_file') ? blobs + 3 : 1 }, (_, i) => `${p}:${i + 1}`),
  );
  let kills = 0;
  await inLanes(3, cases, async (fault) => {
    const { mac, disk: its } = begin();
    const killed = await tryRestore(t, mac, { ...env, XINU_FAULT: fault });
    assert.equal(killed.signal, 'SIGKILL', `${fault}: ${killed.lines.slice(-4).join('\n')}`);
    kills += 1;
    // Nobody listened before the ledger had been gone through.
    const step = existsSync(join(mac.root, 'restore', 'journal.json')) ? mac.files.journal()?.step : 'done';
    if (!['replayed', 'claimed', 'done'].includes(step ?? ''))
      assert.ok(!killed.lines.some((l) => l.includes('"step":"serve"')), `${fault} at ${step}`);
    const again = await tryRestore(t, mac, env);
    assert.ok(again.status !== null, `${fault}: ${again.lines.slice(-4).join('\n')}`);
    assert.deepEqual(endOf(mac, again.status.report), wanted, fault);
    const { manifest } = await openSet(t, its, key, setsIn(its).at(-1) ?? '');
    assert.equal(manifest.epoch, again.status.report['epoch'], 'a first set of what was restored');
    rmSync(dirname(mac.root), { recursive: true, force: true });
  });
  assert.equal(kills, cases.length);
  t.diagnostic(`${kills} kills`);
});

test('restore.crash_matrix: killed inside and between the migrations of a newer build, it ends in the same state', async (t) => {
  const release = join(dirname(tempRoot(t)), 'release');
  const [{ key, disk, set }] = await Promise.all([
    usedDaemon(t),
    buildBundles({ kind: 'development', outDir: release }),
  ]);
  // The highest number and not how many there are: a number may be kept for a lane that is still being built.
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
