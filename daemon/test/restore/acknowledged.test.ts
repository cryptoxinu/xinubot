import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { RestoreAnswer, RestoreView } from '@xinu/proto';
import { mayCall } from '../../src/gateway/permissions.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { insertStored } from '../../src/scheduler/rows.ts';
import { setsIn } from '../support/backup-lab.ts';
import { type NewMac, newMac } from '../support/new-mac.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import {
  onNewMac,
  pairAgain,
  readRestore,
  rested,
  resume,
  resumeUnread,
  spoilFiles,
  tryRestore,
  usedDaemon,
} from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const statusOf = async (d: WholeDaemon) =>
  (await d.mac.call('daemon.restore_status', {})) as unknown as { state: string; report: RestoreReport };
const shown = async (by: ScriptedDevice): Promise<RestoreView | undefined> =>
  ((await by.call('GET', '/restore')) as unknown as RestoreAnswer).restore;
const isPaused = (d: WholeDaemon): boolean =>
  d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'] === '1';
const seenRows = (d: WholeDaemon): unknown[] =>
  d
    .rows("SELECT body FROM audit_log WHERE kind = 'restore.seen' ORDER BY n")
    .map((r) => JSON.parse(String(r['body'])) as unknown);
/** The same device at a daemon that has started again. */
const same = (d: WholeDaemon, was: ScriptedDevice): ScriptedDevice => {
  const { sign, approve, id, epoch, daemonPub } = was;
  return Object.assign(d.phone, { sign, approve, id, epoch, daemonPub });
};

/** By each way there is, with the code that opens the page in an app, and it stays paused. */
async function nothingGoesOn(d: WholeDaemon, phone: ScriptedDevice): Promise<void> {
  const unread = (e: { details?: { reason?: string }; answer?: { body: unknown } }): boolean => {
    assert.match(JSON.stringify([e.details, e.answer?.body]), /restore_unread/);
    return true;
  };
  await assert.rejects(resumeUnread(phone), unread, 'POST /resume');
  await assert.rejects(d.host.port('engine').resume('host'), unread, 'the engine');
  await assert.rejects(d.mac.call('daemon.resume', {}), /came back from a backup/, 'Xinu Host');
  assert.ok(isPaused(d));
}

async function backOnNewMac(t: TestContext): Promise<{
  old: WholeDaemon;
  mac: NewMac;
  d: WholeDaemon;
  phone: ScriptedDevice;
  used: Awaited<ReturnType<typeof usedDaemon>>;
  /** Before the new Mac did anything. */
  began: number;
}> {
  const used = await usedDaemon(t);
  const mac = newMac(t, used);
  const began = Date.now();
  const d = await onNewMac(t, mac, []);
  return { ...{ used, old: used.d, mac, d, began }, phone: await pairAgain(d, used.d.phone) };
}

test('restore.unread: until the owner has read what a restore changed, no way to go on does, also after a restart', async (t) => {
  const { old, mac, d, phone, used, began } = await backOnNewMac(t);
  await nothingGoesOn(d, phone);

  // A device that is no longer known, or was revoked, is told nothing of the set.
  for (const was of [old.phone, used.stolen]) {
    const former = Object.assign(d.clients.device('phone'), { sign: was.sign, id: was.id, epoch: was.epoch });
    for (const answer of [
      await former.raw('GET', '/restore'),
      await former.raw('POST', '/restore/seen', { clientOpId: 'a', restore: 1 }),
    ])
      assert.deepEqual([answer.status, answer.body['code']], [403, 'device_revoked']);
  }

  const { report } = await statusOf(d);
  const view = await shown(phone);
  assert.ok(view !== undefined);
  assert.deepEqual([view.id, view.kind, view.seen, view.paused], [report.epoch, 'restore', false, true]);
  assert.equal(view.setAt, report.setAt);
  assert.ok(view.restoredAt >= view.setAt);
  // The last row that came back, from which a phone counts what it had seen beyond. The rows after it are of this Mac.
  const [last] = d.rows(`SELECT max(n) AS n FROM audit_log WHERE at < ${began}`);
  assert.equal(view.auditN, Number(last?.['n']));
  assert.ok(view.auditN > 0);
  assert.deepEqual(new Set(view.settings.map((s) => s.id)), new Set(report.settingsToSign));

  // Work that a private talk had asked for rests too, and only the device of that talk reads its name.
  const rests = async (slug: string, privateTo: string): Promise<unknown[]> => {
    const thread = `thr_${slug}`;
    d.store.tx((t) => {
      t.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
         VALUES (?, 'primary', 'personal', '', 1, ?, '[]', ?, 0)`,
      ).run([thread, JSON.stringify(NO_LABELS), privateTo]);
      insertStored(t, {
        ...{ bot: 'primary', slug, space: 'personal', originThread: thread },
        ...{ fileSha: '', version: 1, approvedVersion: 1, approvedDigest: null, enabled: true },
        ...{ priority: 'normal', provenance: 'user', unread: 0, failures: 0, budgetHits: 0 },
        ...{ holds: [{ cause: 'restore', since: 0 }], nextDueAt: null, nextKey: null, zone: null },
        ...{ mandateId: null, authority: null, addresses: [], labels: NO_LABELS, threadId: null },
        ...{ perRunMicro: 0, perDayMicro: 0, results: 0, toldDigest: null, offerAfter: null },
        ...{ offByBot: false, createdAt: 0 },
      });
    });
    return ((await shown(phone))?.automations ?? []).map((a) => a.slug);
  };
  assert.ok(
    !(await rests('gift-theirs', 'another')).includes('gift-theirs'),
    'no other device reads its name',
  );
  assert.ok((await rests('gift-own', phone.id)).includes('gift-own'));
  d.store.tx((t) => t.prepare("DELETE FROM automations WHERE slug LIKE 'gift-%'").run());

  // Saying so for another restore is none.
  await assert.rejects(phone.change('POST', '/restore/seen', { restore: view.id - 1 }), { code: 'conflict' });
  await nothingGoesOn(d, phone);
  // A command line can neither say so nor go on.
  for (const route of ['POST /restore/seen', 'POST /resume'] as const) assert.ok(!mayCall('cli', route));
  // A pause that names when the Mac is back ends at no time by itself.
  await d.host.port('engine').pause('host', d.host.clock.now() + 1);
  await rested(Object.assign(d, { phone }));
  await d.stop();

  // The question stands after a restart, and so does the answer. It is one act and one row, however often it is said.
  const second = await onNewMac(t, mac, []);
  const there = same(second, phone);
  await nothingGoesOn(second, there);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await there.change('POST', '/restore/seen', { restore: view.id }), { seen: true });
  assert.ok(isPaused(second), 'to have read it lets nothing go on by itself');
  assert.deepEqual(seenRows(second), [{ epoch: view.id, by: phone.id }]);
  await second.stop();

  const third = await onNewMac(t, mac, []);
  assert.equal((await shown(same(third, phone)))?.seen, true);
  assert.deepEqual(await resumeUnread(third.phone), { paused: false });
  assert.equal((await statusOf(third)).state, 'none');
  assert.equal((await shown(third.phone))?.paused, false);
  // A pause of the owner's own asks for nothing to be read again.
  await third.phone.change('POST', '/pause', {});
  assert.deepEqual(await resumeUnread(third.phone), { paused: false });
});

test('restore.unread: a second restore asks again, also from a set in which the first had been read', async (t) => {
  const { d, phone, used } = await backOnNewMac(t);
  const one = await readRestore(phone);
  await resume(phone);
  await rested(Object.assign(d, { phone }));
  await phone.change('POST', '/backup/run', {});
  await rested(d);
  await d.host.port('backupService').idle();
  await d.stop();

  const set = setsIn(used.disk).at(-1) ?? '';
  assert.match(set, new RegExp(`-e${one.id}-`));
  const next = await onNewMac(t, newMac(t, { ...used, set }), []);
  const back = await pairAgain(next, phone);
  assert.equal(seenRows(next).length, 1, 'the first one had been read');
  await nothingGoesOn(next, back);
  const two = await shown(back);
  assert.ok(two !== undefined && two.id > one.id && !two.seen);
  assert.ok(two.setAt > one.setAt && two.auditN > one.auditN, 'what is gone since the first is known');
  await assert.rejects(back.change('POST', '/restore/seen', { restore: one.id }), { code: 'conflict' });
  await assert.rejects(next.mac.call('daemon.restore_seen', { epoch: one.id }));
  await nothingGoesOn(next, back);
  assert.deepEqual(await resume(back), { paused: false });
});

test('restore.unread: who restores again before anyone had read the first is told of the whole gap', async (t) => {
  const { d, phone, used } = await backOnNewMac(t);
  const one = await shown(phone);
  assert.ok(one !== undefined && !one.seen);
  // The first set after a restore is made by itself.
  await rested(Object.assign(d, { phone }));
  await d.host.port('backupService').idle();
  await d.stop();
  const set = setsIn(used.disk).at(-1) ?? '';
  assert.match(set, new RegExp(`-e${one.id}-`));

  const next = await onNewMac(t, newMac(t, { ...used, set }), []);
  const back = await pairAgain(next, phone);
  const gap = (v?: RestoreView) => [v?.setAt, v?.auditN];
  const two = await shown(back);
  assert.ok(two !== undefined && two.id > one.id && !two.seen);
  assert.deepEqual(gap(two), gap(one));
  assert.equal((await statusOf(next)).report.setAt, one.setAt, 'in Xinu Host, too');
  await readRestore(back);
  assert.deepEqual(gap(await shown(back)), gap(one), 'the page says the same after it was read');
});

test('restore.unread: the old Mac, which still answers, can say nothing for the new one', async (t) => {
  const { old, mac, d, phone, used } = await backOnNewMac(t);
  const view = await shown(phone);
  assert.ok(view !== undefined);
  await rested(Object.assign(d, { phone }));
  await d.stop();

  const still = await wholeDaemon(t, [], {
    backup: { root: used.disk, key: JSON.stringify(used.key) },
    again: { root: old.root, secrets: Object.fromEntries(old.mac.secrets) },
  });
  const there = same(still, old.phone);
  assert.deepEqual(await there.call('GET', '/restore'), {});
  await assert.rejects(there.change('POST', '/restore/seen', { restore: view.id }), { code: 'not_found' });
  await assert.rejects(still.mac.call('daemon.restore_seen', { epoch: view.id }));
  // It never was restored, so its own pause is as it always was.
  await there.change('POST', '/pause', {});
  assert.deepEqual(await resumeUnread(there), { paused: false });
  await still.stop();

  const again = await onNewMac(t, mac, []);
  await nothingGoesOn(again, same(again, phone));
});

test('restore.unread: an owner without a phone reads it in Xinu Host, also when the journal was damaged before there was a report', async (t) => {
  const used = await usedDaemon(t);
  const without = await spoilFiles(t, used);
  const mac = newMac(t, { ...used, without });
  const killed = await tryRestore(t, mac, { XINU_FAULT: 'before_restore_replayed:1' });
  assert.equal(killed.signal, 'SIGKILL', killed.lines.slice(-4).join('\n'));
  assert.equal(mac.files.report(), null);
  for (const name of ['journal.json', 'found.json']) rmSync(join(mac.root, 'restore', name));

  const d = await onNewMac(t, mac, []);
  const { state, report } = await statusOf(d);
  assert.equal(state, 'awaiting_owner');
  assert.deepEqual([report.set, report.expired], [used.set, 1]);
  assert.ok(without.length > 0);
  assert.deepEqual(new Set(report.lost), new Set(without), 'it names what did not come back');
  await assert.rejects(d.mac.call('daemon.resume', {}), /came back from a backup/);
  for (let i = 0; i < 2; i++) await d.mac.call('daemon.restore_seen', { epoch: report.epoch });
  assert.deepEqual(seenRows(d), [{ epoch: report.epoch, by: 'host' }]);
  await d.mac.call('daemon.resume', {});
  assert.equal(isPaused(d), false);
  assert.equal((await statusOf(d)).state, 'none');
});
