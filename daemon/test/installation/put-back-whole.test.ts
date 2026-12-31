import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { InstallationView } from '@xinu/proto';
import { DISK_FLOOR } from '../../src/engine/disk.ts';
import { faultPoints } from '../../src/engine/fault.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { openSet, plainFiles, setsIn } from '../support/backup-lab.ts';
import {
  type Copy,
  OTHER,
  asked,
  bytesIn,
  newBot,
  openCopy,
  placeCopy,
  sendAll,
  switched,
  takenAlong,
} from '../support/copy-back.ts';
import { inLanes } from '../support/fault-harness.ts';
import { joins } from '../support/hosted.ts';
import { until } from '../support/model-lab.ts';
import { type NewMac, newMac, step3 } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { copyOf, tryRestore } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What the restored bot has, without what differs from one restore to the next. */
function endOf(mac: NewMac, report: Record<string, unknown>): Record<string, unknown> {
  const db = new DatabaseSync(join(mac.root, 'xinu.db'), { readOnly: true });
  try {
    const all = (sql: string): string[] =>
      db
        .prepare(sql)
        .all()
        .map((r) => Object.values(r).join(' '));
    return {
      report: { ...report, epoch: 0, installId: '' },
      // The list of installations knows this one by the id of the bot that the copy took the place of.
      former: all("SELECT value FROM meta WHERE key = 'restored_install'"),
      isNew: all("SELECT value FROM meta WHERE key IN ('never_used', 'restore_staging')"),
      messages: all('SELECT id, blocks FROM messages ORDER BY id'),
      devices: all('SELECT id, state FROM devices ORDER BY id'),
      blobs: readdirSync(join(mac.root, 'blobs')).sort(),
      ledger: readFileSync(join(mac.root, 'ledger', 'revocations.jsonl'), 'utf8'),
      home: readdirSync(join(mac.root, 'home')).sort(),
      // What was here before stays aside for Xinu Host, and nothing of the copy or of the way here.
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

test('put_back.whole: a copy goes all the way, killed at each step of the journal, and the bot beside it keeps every byte', async (t) => {
  // On the same computer another person has a bot, which has ended, so that whatever changes there was not done by it.
  const beside = await takenAlong(t, { word: 'cinnamon', operatorName: OTHER });
  const theirs = bytesIn(beside.root, beside.disk);
  assert.ok(Object.keys(theirs).length > 10);

  const c: Copy = await takenAlong(t);
  const { d, disk } = await newBot(t);
  await openCopy(d.phone, c);
  assert.equal((await sendAll(d.phone, c)).state, 'whole');
  await placeCopy(d.phone, c);
  await until('Xinu Host is asked', () => asked(d) !== undefined);
  const [install] = d.rows("SELECT value FROM meta WHERE key = 'install_id'");
  await d.stop();
  assert.deepEqual(bytesIn(disk), {});
  const first = switched({ d, disk, copy: c });

  const parent = join(dirname(tempRoot(t)), 'cases');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  // The program is compiled once for all the starts.
  const env = { NODE_COMPILE_CACHE: join(parent, 'compiled') };
  const begin = (name: string): ReturnType<typeof copyOf> => copyOf(first, disk, join(parent, name));

  const whole = begin('whole');
  const done = await tryRestore(t, whole.mac, env);
  assert.ok(done.status !== null, done.lines.slice(-6).join('\n'));
  assert.equal(
    done.status.state,
    'awaiting_owner',
    'nothing goes on before the person has read what came back',
  );
  const wanted = endOf(whole.mac, done.status.report);
  assert.deepEqual([wanted['former'], wanted['isNew']], [[String(install?.['value'])], []]);
  assert.deepEqual(wanted['left'], ['aside']);
  assert.ok((wanted['messages'] as string[]).some((m) => m.includes('marzipan')));
  // Its backups go on at the place that this computer has for them.
  const { manifest } = await openSet(t, whole.disk, c.key, setsIn(whole.disk).at(-1) ?? '');
  assert.equal(manifest.epoch, done.status.report['epoch']);

  const points = faultPoints().filter((p) => /^(before|after)_restore_/.test(p));
  assert.equal(points.length, 16);
  await inLanes(3, points, async (point) => {
    const { mac } = begin(point);
    const killed = await tryRestore(t, mac, { ...env, XINU_FAULT: `${point}:1` });
    assert.equal(killed.signal, 'SIGKILL', `${point}: ${killed.lines.slice(-4).join('\n')}`);
    // The sealed files are there for as long as the restore may need them.
    const step = new RestoreFiles(mac.root).journal()?.step;
    if (['begun', 'fetched', 'verified'].includes(step ?? ''))
      assert.ok(existsSync(join(mac.root, 'restore', 'incoming')), `${point} at ${step}`);
    const again = await tryRestore(t, mac, env);
    assert.ok(again.status !== null, `${point}: ${again.lines.slice(-4).join('\n')}`);
    assert.deepEqual(endOf(mac, again.status.report), wanted, point);
    rmSync(dirname(mac.root), { recursive: true, force: true });
  });

  // The person comes in with the code at the host and the key on their paper, and signs anew who runs the computer.
  const back = await wholeDaemon(t, [], {
    ...{ hosted: { operatorName: OTHER }, backup: { root: disk, key: JSON.stringify(c.key) } },
    again: { root: first.root, secrets: first.secrets },
  });
  const phone = back.device('phone');
  await joins(phone, back.host.port('pairing').begin().qr, c.paper);
  const view = (await phone.call('GET', '/installation')) as unknown as InstallationView;
  assert.deepEqual([view.hosted, view.operatorName, view.notice], [true, OTHER, 'pending']);
  await back.stop();

  assert.deepEqual(bytesIn(beside.root, beside.disk), theirs, 'the bot beside it has every byte that it had');
});

test('put_back.room: the sealed files lie here already, so the largest is not counted a second time', async (t) => {
  const c = await takenAlong(t);
  const { d, disk } = await newBot(t);
  await openCopy(d.phone, c);
  await sendAll(d.phone, c);
  await placeCopy(d.phone, c);
  await until('Xinu Host is asked', () => asked(d) !== undefined);
  await d.stop();
  const mac = switched({ d, disk, copy: c });
  const { manifest } = await openSet(t, c.folder, c.key, c.set);
  const sizes = [...manifest.files, ...manifest.blobs].map((f) => f.size);
  const needs = sizes.reduce((sum, n) => sum + n, 0) + Math.max(...sizes) + DISK_FLOOR;

  await assert.rejects(step3(mac, { free: needs - 1 }), { code: 'disk_low' });
  assert.equal(mac.files.journal()?.step, 'begun');
  assert.ok(existsSync(join(mac.root, 'restore', 'incoming')), 'it can be tried again');
  await step3(mac, { free: needs });
  assert.equal(mac.files.journal()?.step, 'placed');
  assert.ok(!existsSync(join(mac.root, 'restore', 'incoming')));

  // From a place of backups the largest comes over here first, and is opened after that.
  const other = newMac(t, { disk: c.folder, key: c.key, set: c.set });
  await assert.rejects(step3(other, { free: needs }), { code: 'disk_low' });
});
