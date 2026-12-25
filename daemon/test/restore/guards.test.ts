import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { sealBytes, withTag } from '../../src/backup/seal.ts';
import { type DaemonModule, rehearse } from '../../src/host.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { fakeModule } from '../support/fake-start.ts';
import { newMac } from '../support/new-mac.ts';
import { tempStore } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, resume, says, usedDaemon } from '../support/used-daemon.ts';

test('restore.epoch_fresh: with a slow clock the epoch is still above the one that was claimed at the destination', async (t) => {
  const { disk, key, set } = await usedDaemon(t);
  const path = join(disk, 'claim.age');
  rmSync(path);
  const claim = { installId: 'another-mac', epoch: 4_000_000_000, at: 1 };
  await sealBytes(Buffer.from(withTag(JSON.stringify(claim), key)), path, key);
  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const { report } = (await d.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  assert.equal(report.epoch, 4_000_000_001);
});

test('restore.old_ledger: with the ledger of the day before, a phone that was revoked since then keeps everything waiting', async (t) => {
  let before: Buffer | null = null;
  const {
    d: old,
    disk,
    key,
    set,
    stolen,
  } = await usedDaemon(t, {
    async made(d, disk) {
      await d.mac.call('daemon.backup_keep', {
        set: d.host.port('backupService').status().sets[0]?.name ?? '',
        keep: true,
      });
      before = readFileSync(join(disk, 'ledger.age'));
    },
    // A later set knows of the revoked phone. Then the folder as a whole goes back in time, but for that set.
    async after(d) {
      await d.phone.change('POST', '/backup/run', {});
      await rested(d);
    },
  });
  assert.ok(before !== null);
  writeFileSync(join(disk, 'ledger.age'), before);
  const d = await onNewMac(t, newMac(t, { disk, key, set }), [says('Here I am.')]);
  const { report } = (await d.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  assert.equal(report.ledgerCopy, 'missing');
  const phone = await pairAgain(d, old.phone);
  await assert.rejects(resume(phone), (e: { answer: { body: { details?: { reason?: string } } } }) => {
    assert.equal(e.answer.body.details?.reason, 'ledger_missing');
    return true;
  });
  const waits = d.rows("SELECT id FROM devices WHERE state = 'revoked'").map((x) => x['id']);
  assert.ok(waits.includes(stolen.id));
});

test('restore_test.isolated: a module that reaches for the network in the rehearsal of a set ends it', async (t) => {
  const server = createServer();
  let reached = 0;
  server.on('connection', () => (reached += 1));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const { store, clock, log } = tempStore(t);
  const tries: [string, Partial<DaemonModule>][] = [
    ['wire', { wire: () => void createConnection(port, '127.0.0.1') }],
    ['reconcile', { core: true, reconcile: async () => void (await fetch(`http://127.0.0.1:${port}`)) }],
    [
      'reconcile, later',
      {
        core: true,
        async reconcile() {
          await Promise.resolve();
          createConnection(port, '127.0.0.1');
        },
      },
    ],
  ];
  for (const [what, o] of tries)
    await assert.rejects(
      rehearse({ clock, log, store, entries: [{ module: fakeModule('it', o) }] as never }),
      /no network/,
      what,
    );
  assert.equal(reached, 0);
});
