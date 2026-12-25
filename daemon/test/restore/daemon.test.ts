import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { RestoreReport } from '../../src/restore/report.ts';
import { plainFiles, setsIn } from '../support/backup-lab.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { newMac } from '../support/new-mac.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { postTool, rested, says, usedDaemon } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('restore.rehearsal: a used daemon is backed up, lost, restored in an empty folder, and goes on with the same chat', async (t) => {
  const { d: old, key, disk, set, thread, post: sent, stolen } = await usedDaemon(t);
  assert.equal(sent.ran.length, 1);
  assert.ok(old.lines.some((l) => l.includes('backup.done')));
  const { id: phoneId, epoch: before, sign } = old.phone;

  const mac = newMac(t, { disk, key, set });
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
  const now = await rested(d);
  assert.ok(
    setsIn(disk).some((x) => x.includes(`-e${told.report.epoch}-`)),
    JSON.stringify(now),
  );
  assert.ok(setsIn(disk).includes(set), 'the one that was restored from stays, though it is of the same day');
  assert.equal((await status()).state, 'awaiting_owner');
  assert.equal(d.script.seen.length, 0);
  const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
  assert.deepEqual(await d.phone.change('POST', '/resume', { authority }), { paused: false });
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
