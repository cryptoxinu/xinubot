import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { test } from 'node:test';
import { DISK_FLOOR } from '../../src/engine/disk.ts';
import { worksOf } from '../../src/export/notes.ts';
import { Exports } from '../../src/export/service.ts';
import { backupLab } from '../support/backup-lab.ts';
import { newExportKey } from '../support/export-lab.ts';
import { onEnd } from '../support/on-end.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE } from '../support/temp-store.ts';

test('export.look: freeing exactly the shortage covers the database copy and the archive', async (t) => {
  const lab = await backupLab(t);
  const { clock, log, newId, dir, store } = lab;
  insert(store, 'devices', [
    {
      ...{ id: DEVICE, name: 'A phone', kind: 'phone', host_installed: 0, state: 'enrolled' },
      ...{ sign_pub: DEVICE, sign_key_id: DEVICE, namespaces: '[]', capabilities: '[]' },
      ...{ last_seen_at: 0, created_at: 0 },
    },
  ]);
  await lab.say('See the notes.');
  // Just below eight MiB in UTF-8. With headers, padding and the other parts it is over.
  const text = '山'.repeat(349_500);
  const notes = Array.from({ length: 8 }, (_, i) => ({ path: `spaces/work/notes/hill-${i}.md`, text }));
  await lab.edit(...notes);

  const mb = 1024 * 1024;
  const copyBytes = 2 * mb;
  let room = 6 * mb;
  const service = new Exports({
    ...{ clock, log, newId, dir, store: () => store },
    runner: () => lab.runner,
    works: (r) => worksOf(r, lab.home.view(r)),
    waitsAfterRestore: () => false,
    ledgerLacks: () => false,
    free: () => {
      const copies = globSync('exports/*/db.sqlite', { cwd: dir.root }).length;
      return Promise.resolve(DISK_FLOOR + room - copies * copyBytes);
    },
  });
  service.start();
  onEnd(t, () => service.close());
  const { recipient } = await newExportKey();
  const begin = (): string =>
    store.tx((tx) => service.begin(tx, { space: 'work', recipients: { key: recipient } }, DEVICE));
  const look = await service.preview('work', DEVICE);
  assert.equal(look.notes, notes.length);
  assert.ok(look.size > 8 * mb);
  assert.equal(look.short, copyBytes + Math.ceil(1.5 * look.size) - room);
  const first = begin();
  await service.idle();
  const failed = store.readTx((r) => service.state(r, first, DEVICE));
  assert.deepEqual([failed.state, failed.why, failed.short], ['failed', 'disk_full', look.short]);

  room += look.short;
  const second = begin();
  await service.idle();
  const made = service.file(second, DEVICE);
  assert.ok(made.size > 8 * mb && made.size <= look.size);
});
