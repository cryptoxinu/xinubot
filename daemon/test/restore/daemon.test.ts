import assert from 'node:assert/strict';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { RestoreReport } from '../../src/restore/report.ts';
import { plainFiles, setsIn } from '../support/backup-lab.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { type NewMac, newMac } from '../support/new-mac.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { onNewMac, pairAgain, postTool, rested, resume, says, usedDaemon } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

test('restore.rehearsal: a used daemon is backed up, lost, restored in an empty folder, and goes on with the same chat', async (t) => {
  const { d: old, key, disk, set, thread, post: sent, stolen } = await usedDaemon(t);
  assert.equal(sent.ran.length, 1);
  assert.ok(old.lines.some((l) => l.includes('backup.done')));
  const { id: phoneId, epoch: before, sign } = old.phone;

  const mac = newMac(t, { disk, key, set });
  // The new Mac has an older version of Xinu Host than the one that is lost.
  const more = { data: mac.root, helper: { fixtures: {}, secrets: mac.secrets, backup: mac.backup } };
  // Killed twice in the real program: between two files on their way into place, and inside the replay.
  for (const at of ['after_restore_file:1', 'before_restore_replayed:1']) {
    const run = await startDaemon(t, { ...more, env: { XINU_FAULT: at } });
    assert.equal((await run.ended).signal, 'SIGKILL', `${at}: ${run.lines().slice(-30).join('\n')}`);
  }

  const again = postTool();
  // Memory reads what was said and not read before the set, once the owner lets things go on.
  let read = 0;
  const answers = (seen: Seen): Turn => {
    if (!JSON.stringify(seen.blocks).includes('<owner_said>')) return says('The word was marzipan.');
    read += 1;
    return says('{"items":[]}');
  };
  const d = await wholeDaemon(t, answers, {
    ...{ tools: [again], backup: { root: disk, key: JSON.stringify(key) } },
    again: { root: mac.root, secrets: mac.secrets },
  });
  const status = async () =>
    (await d.mac.call('daemon.restore_status', {})) as unknown as { state: string; report: RestoreReport };
  const told = await status();
  // The third is the device that signs what the test sets up.
  assert.deepEqual([told.report.set, told.report.ledgerCopy, told.report.devicesRevoked], [set, 'ok', 3]);
  assert.ok(told.report.epoch > before);
  assert.equal(told.report.newer, '1.2.0', 'the report says that the backup is from a newer one');
  assert.deepEqual([told.report.expired, told.report.unconfirmed], [1, []]);
  assert.equal(told.report.settingsToSign.length, 3, 'the provider and two limits');

  // The device that was revoked after the set was made cannot come back, not as itself and not with a new code.
  const thief = d.clients.device('phone');
  thief.sign = stolen.sign;
  const { qr } = d.host.port('pairing').begin();
  await assert.rejects(thief.pair(qr, { rePair: { deviceId: stolen.id, epoch: stolen.epoch } }));

  // Of all that the restore has revoked, one alone was removed, and before that.
  const [{ at: restored = 0 } = {}] = JSON.parse(
    String(d.rows("SELECT value FROM meta WHERE key = 'restored_from'")[0]?.['value']),
  ) as { at?: number }[];
  const removed = d.rows('SELECT id FROM devices WHERE revoked_at < ?', restored);
  assert.deepEqual(
    removed.map((x) => x['id']),
    [stolen.id],
  );

  // The phone is known by its key, says what it knows, and finds everything as it was.
  d.phone.sign = sign;
  await d.phone.pair(d.host.port('pairing').begin().qr, { rePair: { deviceId: phoneId, epoch: before } });
  await assert.rejects(d.phone.snapshot(), { code: 'conflict' });
  assert.deepEqual(await d.phone.call('POST', '/sync/ledger', { entries: [] }), { applied: [], open: [] });
  const s = await d.phone.snapshot();
  assert.ok(s.threads.some((x) => x.id === thread));
  assert.match(JSON.stringify(s.messages), /marzipan[^]*It is noted\./);
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length, 0);

  // Nothing begins before the owner says so. Then a first set under the new epoch lies there already.
  assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
  assert.equal(s.paused, true, 'the event is before the snapshot, so the snapshot says it');
  const now = await rested(d);
  assert.ok(
    setsIn(disk).some((x) => x.includes(`-e${told.report.epoch}-`)),
    JSON.stringify(now),
  );
  assert.ok(setsIn(disk).includes(set), 'the one that was restored from stays, though it is of the same day');
  assert.equal((await status()).state, 'awaiting_owner');
  assert.equal(d.script.seen.length, 0);
  assert.deepEqual(await resume(d.phone), { paused: false });
  assert.equal((await status()).state, 'none');
  d.signIn();
  assert.equal(await d.ask(thread, 'What was the word?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(JSON.stringify(d.script.seen), /marzipan[^]*What was the word/);
  assert.equal(again.ran.length, 0, 'nothing is sent a second time');
  assert.ok(read > 0, 'what was still to be read came back with the set');
  // The phone brought its ledger, and that goes out to the disk by itself.
  await d.host.port('backupService').idle();
  assert.deepEqual([plainFiles(mac.root), readdirSync(join(mac.root, 'restore', 'staging'))], [[], []]);
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
});

/** Everything of the set is in place and gone through, and the first set of what was restored is still to be made. */
async function killedBeforeItsFirstSet(
  t: TestContext,
): Promise<{ mac: NewMac; disk: string; phone: WholeDaemon['phone'] }> {
  const { d: old, key, disk, set } = await usedDaemon(t);
  const mac = newMac(t, { disk, key, set });
  const killed = await startDaemon(t, {
    ...{ data: mac.root, helper: { fixtures: {}, secrets: mac.secrets, backup: mac.backup } },
    env: { XINU_FAULT: 'before_snapshot:1' },
  });
  assert.equal((await killed.ended).signal, 'SIGKILL', killed.lines().slice(-20).join('\n'));
  assert.equal(mac.files.journal()?.step, 'replayed');
  return { mac, disk, phone: old.phone };
}

test('restore.first_set: without its journal, which was damaged, a restore still makes its first set at once, and just one', async (t) => {
  const { mac, disk } = await killedBeforeItsFirstSet(t);
  // As Xinu Host does it with a journal that nobody can read, once the owner has accepted the report.
  for (const name of ['journal.json', 'found.json']) rmSync(join(mac.root, 'restore', name));

  const report = (): RestoreReport | null => mac.files.report<RestoreReport>();
  const ofThis = (): string[] => setsIn(disk).filter((x) => x.includes(`-e${report()?.epoch}-`));
  assert.deepEqual(ofThis(), []);
  const first = await onNewMac(t, mac, []);
  await until('the first set', () => report()?.checks.some((c) => c.name === 'first_set' && c.ok) === true);
  assert.equal(ofThis().length, 1);
  assert.equal(mac.files.journal(), null);
  await first.stop();

  const next = await onNewMac(t, mac, []);
  assert.equal(next.host.port('restoreSteps').owesSet(), false);
  await next.host.port('backupService').idle();
  assert.equal(ofThis().length, 1);
});

test('restore.report_lost: damaged or gone before the owner has read it, the report is shown all the same', async (t) => {
  const { mac, disk, phone: was } = await killedBeforeItsFirstSet(t);
  const path = join(mac.root, 'restore', 'report.json');
  const damaged = (text: string) => () => writeFileSync(path, text);
  const status = (d: WholeDaemon) => d.mac.call('daemon.restore_status', {});
  const stateOf = async (d: WholeDaemon) => ((await status(d)) as unknown as { state: string }).state;
  const before = setsIn(disk);
  const made = mac.files.report<RestoreReport>();
  assert.ok(made !== null);
  const checks = [...made.checks, { name: 'first_set', ok: true }];
  const whole = { state: 'awaiting_owner', journal: null, report: { ...made, checks } };

  damaged('{"kind":"resto')();
  const first = await onNewMac(t, mac, []);
  await until('the end of the restore', () => mac.files.journal() === null);
  assert.equal(setsIn(disk).filter((x) => !before.includes(x)).length, 1);
  assert.deepEqual(await status(first), whole);
  await first.stop();
  for (const harm of [() => rmSync(path), damaged(''), damaged('[]'), damaged('{}')]) {
    harm();
    const next = await onNewMac(t, mac, []);
    assert.deepEqual(await status(next), whole);
    assert.equal(next.host.port('restoreSteps').owesSet(), false);
    await next.stop();
  }

  // Once the owner has let things go on, a pause of their own is no restore that waits for them.
  const d = await onNewMac(t, mac, []);
  const phone = await pairAgain(d, was);
  await resume(phone);
  assert.equal(await stateOf(d), 'none');
  rmSync(path);
  await phone.change('POST', '/pause', {});
  assert.equal(await stateOf(d), 'none');
});
