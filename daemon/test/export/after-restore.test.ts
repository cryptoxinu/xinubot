import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { ExportPreview } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { openExport } from '../../src/export/open.ts';
import { everythingIn, filesIn, newExportKey } from '../support/export-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { onEnd } from '../support/on-end.ts';
import { askExport, fetchExport, madeExport } from '../support/phone-export.ts';
import type { Refused } from '../support/scripted-client.ts';
import { onNewMac, pairAgain, resume, usedDaemon } from '../support/used-daemon.ts';

test('export.after_restore: on a new Mac the open one has ended, and none is made before the owner has gone on', async (t) => {
  const own = await newExportKey();
  const old = await usedDaemon(t, {
    // It waits for its device while the set is made.
    async before(d) {
      const id = await askExport(d.phone, 'personal', own.recipient);
      assert.equal((await madeExport(d.phone, id)).state, 'ready');
    },
  });
  // The first set after the restore does not count as made before this.
  const first = Promise.withResolvers<void>();
  watchFaults((p) => (p === 'before_restore_claimed' ? first.promise : undefined));
  const d = await onNewMac(t, newMac(t, old), []);
  // Before the daemon stops, which waits for that set.
  onEnd(t, () => {
    watchFaults(null);
    first.resolve();
  });
  const states = (): unknown[] =>
    d.rows('SELECT state, why FROM exports ORDER BY created_at').map((e) => [e['state'], e['why']]);
  assert.deepEqual(states(), [['stopped', 'restored']]);

  const phone = await pairAgain(d, old.d.phone);
  const waits = (e: Refused): boolean => {
    assert.match(JSON.stringify(e.answer.body), /"reason":"restore"/);
    return true;
  };
  await assert.rejects(phone.call('GET', '/exports/preview?space=personal'), waits);
  await assert.rejects(askExport(phone, 'personal', own.recipient), waits);
  assert.equal(states().length, 1);

  await resume(phone);
  // The first set of this Mac may take long, or have no disk to go to. Nobody waits for it.
  assert.ok(d.host.port('restoreSteps').owesSet());
  const look = (await phone.call('GET', '/exports/preview?space=personal')) as unknown as ExportPreview;
  const id = await askExport(phone, 'personal', own.recipient, look.recovery);
  first.resolve();
  assert.equal((await madeExport(phone, id)).state, 'ready');
  const outside = dirname(d.root);
  const [file, folder] = [join(outside, 'saved.tar.age'), join(outside, 'opened')];
  await fetchExport(phone, id, file);
  await openExport({ file, key: own.text, folder, mark: () => Promise.resolve() });
  assert.ok(everythingIn(filesIn(folder)).includes('marzipan'), 'what the owner had said on the old Mac');
});
