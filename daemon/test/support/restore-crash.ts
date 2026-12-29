import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { faultPoints } from '../../src/engine/fault.ts';
import '../../src/restore/journal.ts';
import { openSet, plainFiles, setsIn } from './backup-lab.ts';
import { inLanes } from './fault-harness.ts';
import { type NewMac, newMac } from './new-mac.ts';
import { tempRoot } from './temp-store.ts';
import { copyOf, tryRestore, usedDaemon } from './used-daemon.ts';

/** What a finished restore leaves, without what differs from one restore to the next. */
export function endOf(mac: NewMac, report: Record<string, unknown>): Record<string, unknown> {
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

/**
 * Kills a restore on one side of each of its steps, and there between any two files. Every start is a real daemon, and the
 * two sides together come near to the time that one file may take.
 */
export async function crashMatrix(t: TestContext, side: 'before' | 'after'): Promise<void> {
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

  const points = faultPoints().filter((p) => p.startsWith(`${side}_restore_`));
  assert.equal(points.length, 8);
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
}
