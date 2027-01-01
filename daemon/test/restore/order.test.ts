import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { SealedPlace, emptyFolders } from '../../src/backup/place.ts';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { readCopy, writeCopy } from '../../src/ledger/copy.ts';
import { entryOf } from '../../src/ledger/entries.ts';
import { rewriteLedger } from '../../src/ledger/file.ts';
import { takeNewestLedger } from '../../src/restore/newest.ts';
import { FolderDestination } from '../support/folder-destination.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HALL = 'The umbrella is in the hall.';
const SHED = 'The ladder is behind the shed.';
const PORCH = 'The kayak is under the porch.';
const ATTIC = 'The sledge is in the attic.';

const known = async (phone: WholeDaemon['phone']): Promise<unknown[]> => {
  const { items } = await phone.call('GET', '/memory/search?space=personal');
  return (items as { value: string; tombstoneId?: string }[])
    .filter((x) => x.tombstoneId === undefined)
    .map((x) => x.value)
    .sort();
};

test('restore.replay_order, restore.old_set: what was forgotten, taken back, purged and revoked after a set all holds', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, [], { backup: { root: disk, key: JSON.stringify(key) } });
  const post = (route: string, body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `/memory/${route}`, body);
  const ids: string[] = [];
  for (const text of [HALL, SHED, PORCH, ATTIC]) {
    const { id } = await post('facts', { space: 'personal', bot: 'primary', text, to: 'all' });
    ids.push(id as string);
  }
  const [umbrella = '', ladder = '', kayak = '', sledge = ''] = ids;
  // Forgotten and taken back before the set: both stand in the ledger, and the set has the fact as it is.
  const early = await post('forget', { refs: [sledge] });
  await post('forget', { undo: early['tombstoneId'] as string });
  d.store.tx((tx) =>
    tx
      .prepare('INSERT OR REPLACE INTO vectors (item, model, v, created_at) VALUES (?, 1, ?, 0)')
      .run([umbrella, new Uint8Array(384)]),
  );
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);

  // A house belongs to the device identity in the old set, never to a new pairing.
  d.store.tx((t) =>
    t.prepare("INSERT INTO house_homes (id,name,created_at) VALUES (?, 'Lake house', 1)").run([d.phone.id]),
  );
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  const backups = d.host.port('backupService');
  await backups.idle();
  const [set = ''] = setsIn(disk);

  await post('forget', { refs: [umbrella] });
  const { tombstoneId } = await post('forget', { refs: [ladder] });
  await post('forget', { undo: tombstoneId as string });
  const authority = d.phone.own({ kind: 'purge', refs: [kayak] }) as unknown as JsonObject;
  await post('purge', { refs: [kayak], authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  await d.phone.change('POST', `/devices/${other.id}/revoke`);
  assert.deepEqual(await known(d.phone), [SHED, ATTIC]);
  await backups.idle();
  await d.stop();

  const { folder } = await openSet(t, disk, key, set);
  const copy = new DatabaseSync(join(folder, 'xinu.db'), { readOnly: true });
  t.after(() => copy.close());
  const count = (table: string): unknown => copy.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n'];
  assert.deepEqual([count('facts'), count('vectors')], [4, 0], 'vectors.not_in_set');

  assert.equal(count('house_homes'), 1);

  // A disagreement in the two histories still leaves every verified end in force.
  const incomplete = join(dirname(tempRoot(t)), 'incomplete');
  cpSync(disk, incomplete, { recursive: true });
  const dataDir = tempRoot(t);
  const backup = join(dataDir, 'backup');
  emptyFolders(backup);
  const worker = new WorkerLink();
  const place = (root: string): SealedPlace =>
    new SealedPlace({ to: new FolderDestination({ root, dataDir }), worker, key, backup });
  try {
    const here = place(incomplete);
    const original = readCopy((await here.getText('ledger.age')) ?? assert.fail('no ledger'));
    // A longer fork never saw the purge or revocation. Both must survive from the shorter side.
    const kept = original.lines.filter((l) => l.kind !== 'purge' && l.kind !== 'device');
    const fork = rewriteLedger(
      kept.map((l, i) => ({ ...entryOf(l), n: i + 10 })),
      0,
    );
    await here.putText('ledger.age', writeCopy(original.keys, fork.text));
    await takeNewestLedger(here, place(disk), Date.now());
  } finally {
    await worker.end();
  }
  const partial = await onNewMac(t, newMac(t, { disk: incomplete, key, set }), []);
  const status = (await partial.mac.call('daemon.restore_status', {})) as unknown as {
    report: RestoreReport;
  };
  assert.equal(status.report.ledgerCopy, 'missing');
  assert.equal(
    partial.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length,
    1,
    'the verified purge survives disagreement',
  );
  assert.deepEqual(await known(await pairAgain(partial, d.phone)), [SHED, ATTIC]);
  await assert.rejects(pairAgain(partial, other), 'the missing tail does not cancel a revocation');
  await partial.stop();

  const n = await onNewMac(t, newMac(t, { disk, key, set }), []);
  assert.deepEqual(n.rows('SELECT id FROM house_homes'), []);
  const { report } = (await n.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  assert.deepEqual([report.set, report.ledgerCopy, report.olderThanPurges], [set, 'ok', 1]);
  const lines = readFileSync(join(n.root, 'ledger', 'revocations.jsonl'), 'utf8')
    .trim()
    .split('\n');
  const kinds = lines.map((l) => (JSON.parse(l) as { kind: string }).kind);
  assert.deepEqual(kinds.slice(0, 7), [
    ...['forget', 'forget_undone'],
    ...['forget', 'forget', 'forget_undone', 'purge', 'device'],
  ]);
  const phone = await pairAgain(n, d.phone);
  assert.deepEqual(await known(phone), [SHED, ATTIC]);
  await assert.rejects(pairAgain(n, other), 'a device that was revoked after the set is not let in');
});
