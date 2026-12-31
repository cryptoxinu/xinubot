import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { NOT_KEPT, withoutHealth } from '../../src/backup/without-health.ts';
import { putTombstone } from '../../src/memory/tombstones.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { HEALTH } from '../../src/tools/labels.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import { everythingIn } from '../support/everything-in.ts';
import { ledgerLab } from '../support/memory-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { NO_LABELS, tempRoot } from '../support/temp-store.ts';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';
import { onNewMac, pairAgain, rested } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  HOME,
  STEPS,
  atHome,
  isIn,
  plus,
  report,
  sendDays,
  shown,
  switchOn,
  walks,
  withSteps,
} from './support/lab.ts';

const ASKS = 'How many steps did I walk?';

test('health.copy: a fact due for purge leaves the copy without a live memory service', (t) => {
  const s = ledgerLab(t);
  const other = s.keep({ value: 'sailmaker' });
  const labels = { ...NO_LABELS, private: true, privateSources: [HEALTH] };
  const gone = s.keep({ subject: 'Walk', predicate: 'note', value: String(STEPS), labels });
  // The copy was taken between recording the purge and removing the row.
  const match = { refs: [gone.id], keyDigests: [], valueDigests: [] };
  s.store.tx((tx) =>
    putTombstone(tx, { id: s.newId('tmb'), kind: 'fact', match, reason: 'asked', mode: 'purge', at: 1 }),
  );
  s.close();
  const db = openDatabase(s.dir.database, { waitMs: 0 });
  try {
    assert.doesNotThrow(() => withoutHealth(db));
    assert.deepEqual(
      db
        .prepare('SELECT id FROM facts')
        .all()
        .map((r) => r['id']),
      [other.id],
    );
  } finally {
    db.close();
  }
});

test('health.no_backup, health.restored: a set that was really made and restored has the number nowhere, the talk has its line, and the switch is off', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, walks(), {
    ...{ signIns: [HOME], backup: { root: disk, key: JSON.stringify(key) }, background: true },
  });
  await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  await d.ask(thread, 'Something else.');
  const late = await report(d, [{ kind: 'steps', day: plus((await shown(d)).to, -5), value: STEPS }]);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();
  const [set = ''] = setsIn(disk);
  assert.ok(isIn(everythingIn(d.root)), 'the host itself has it');
  const { folder, manifest } = await openSet(t, disk, key, set);
  assert.ok(manifest.blobs.length > 0);
  assert.ok(!isIn(everythingIn(folder)), 'the set has it nowhere');
  const { revision } = (await shown(d)).state;
  await d.stop();

  const mac = newMac(t, { disk, key, set });
  const next = await onNewMac(t, mac, []);
  const phone = await pairAgain(next, d.phone);
  assert.ok(!isIn(everythingIn(mac.root)));
  const talk = JSON.stringify((await phone.snapshot()).messages);
  assert.ok(talk.includes(NOT_KEPT), talk);
  assert.ok(talk.includes(ASKS) && !isIn(talk));
  const events = await phone.call('GET', `/threads/${thread}/events`);
  assert.ok(!isIn(events));
  assert.ok(!isIn(next.lines.join('')));

  const now = await shown({ phone });
  assert.deepEqual([now.state.kinds, now.state.holds, now.days], [[], false, []]);
  assert.ok(now.state.revision > revision, 'no number of the switch from before is one of now');
  await assert.rejects(phone.change('POST', '/health-days', late), { code: 'conflict' });
  await switchOn({ phone });
  await assert.rejects(phone.change('POST', '/health-days', late), { code: 'conflict' });
  await sendDays({ ...next, phone }, [{ kind: 'steps', day: plus(now.to, -1), value: 5_000 }]);
  assert.equal((await shown({ phone })).days.length, 1, 'the phone can send the days again');
});

test('health.no_rollback: the copy from before an update has the number nowhere, and after a real way back the talk has its line', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  const { revision } = (await shown(d)).state;
  await d.stop();

  const mac = new UpdateMac(t, await Shelf.open(t), { root: d.root });
  Object.assign(mac, { secrets: Object.fromEntries(d.mac.secrets), memory: d.mac.memory });
  mac.adopt(d.phone);
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0', { sick: true }));
  await mac.up();
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  const { previous, state } = await mac.status();
  assert.equal(state?.state, 'waits_for_owner');
  assert.ok(!isIn(everythingIn(join(mac.root, 'previous'))), 'the copy has it nowhere');
  assert.ok(previous?.dataFrom !== undefined);
  await mac.goBack(previous);
  await mac.daemon.ended;
  await mac.up();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  await mac.rests('went_back');
  const talk = JSON.stringify((await mac.phone.snapshot()).messages);
  assert.ok(talk.includes(NOT_KEPT) && talk.includes(ASKS) && !isIn(talk), talk);
  const now = await shown({ phone: mac.phone });
  assert.deepEqual([now.state.kinds, now.state.holds], [[], false]);
  assert.ok(now.state.revision > revision);
  await mac.down();
  assert.deepEqual(mac.rows('SELECT count(*) FROM health_days'), ['0']);
});
