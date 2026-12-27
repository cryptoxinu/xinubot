import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { readFacts } from '../../src/backup/snapshot.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { openSet } from '../support/backup-lab.ts';
import { newMac } from '../support/new-mac.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, rested, says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const VALUE = 'marigoldfield';
const catches: Turn = {
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'vault_catch', operation: 'catch', args: { quote: VALUE } },
      },
    },
    { stop: 'tool_calls' },
  ],
};
const purgedNotices = (d: WholeDaemon): unknown[] =>
  d.rows("SELECT id FROM cards WHERE kind = 'notice' AND body LIKE '%Purged from this Mac%'");
const messages = (d: WholeDaemon): string => JSON.stringify(d.rows('SELECT blocks FROM messages'));

test('restore.after_catch: with a set made before a catch, one made after it, and a damaged ledger the daemon starts', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const was = await wholeDaemon(t, [says('Good.'), catches, says('It is in the vault.')], {
    backup: { root: disk, key: JSON.stringify(key) },
  });
  const thread = await was.thread();
  await was.ask(thread, 'good morning');
  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [before = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.host.port('backupService').idle();
  await was.mac.call('daemon.backup_keep', { set: before, keep: true });
  await was.ask(thread, `i always say ${VALUE} when they call me back`);
  const caught = was.rows("SELECT id FROM tombstones WHERE kind = 'vault_value'").map((x) => String(x['id']));
  assert.equal(caught.length, 1);
  assert.doesNotMatch(messages(was), /marigoldfield/);
  await was.phone.change('POST', '/backup/run', {});
  const { sets } = await rested(was);
  const after = sets.map((s) => s.name).find((name) => name !== before) ?? '';
  assert.notEqual(after, '');
  await was.host.port('backupService').idle();
  assert.deepEqual((await openSet(t, disk, key, after)).manifest.purges, caught);
  await was.stop();

  for (const set of [after, before]) {
    const mac = newMac(t, { disk, key, set });
    const d = await onNewMac(t, mac, []);
    assert.deepEqual(purgedNotices(d), [], 'nothing was purged, so nothing says so');
    assert.doesNotMatch(messages(d), /marigoldfield/);
    const { report } = (await d.mac.call('daemon.restore_status', {})) as unknown as {
      report: RestoreReport;
    };
    assert.equal(report.olderThanPurges, set === after ? 0 : 1, 'only the first set predates the catch');
    await d.stop();
    if (set !== after) continue;
    // Two lines that a full disk left half written.
    appendFileSync(join(d.root, 'ledger', 'revocations.jsonl'), '{"v":1,"n":\n{"torn\n');
    const next = await onNewMac(t, mac, []);
    assert.equal(next.rows("SELECT value FROM meta WHERE key = 'ledger_rebuilt'").length, 1);
    assert.deepEqual(next.store.readTx(readFacts).openPurges, [], 'the catch stayed closed after rebuild');
    assert.doesNotMatch(messages(next), /marigoldfield/);
    assert.deepEqual(purgedNotices(next), []);
    await next.stop();
  }
});
