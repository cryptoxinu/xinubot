import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { RestoreReport } from '../../src/restore/report.ts';
import { openBytes } from '../../src/backup/seal.ts';
import { openedFor } from '../../src/voices/reply-to.ts';
import { setsIn } from '../support/backup-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { ACCOUNT, insert, seedWork } from '../support/seed-rows.ts';
import {
  onNewMac,
  onlyOurRelay,
  pairAgain,
  postTool,
  readRestore,
  rested,
  resume,
  says,
  spoilFiles,
  usedDaemon,
} from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const status = async (d: WholeDaemon) =>
  (await d.mac.call('daemon.restore_status', {})) as unknown as { state: string; report: RestoreReport };
/** The values of each row, one text for each. */
const rows = (d: WholeDaemon, sql: string): string[] =>
  d.rows(sql).map((r) => Object.values(r).map(String).join(' '));

test('restore.nothing_sent: whatever was under way has ended, is held or is asked for again, also after the resume', async (t) => {
  let seeded = '';
  const used = await usedDaemon(t, {
    before: (d) => {
      seeded = String(d.rows('SELECT id FROM threads')[0]?.['id']);
      seedWork(d.store, seeded);
      d.store.tx((tx) =>
        tx
          .prepare(
            "INSERT INTO plan_leaves (id,account_id,work,turns_a_day,signed_at,created_at) VALUES ('pll_old','acc_old','all',5,0,0)",
          )
          .run(),
      );
      const about = JSON.stringify({ recipients: [], flags: [], accepted: 0 });
      d.store.tx((tx) => {
        tx.prepare('UPDATE drafts SET context = ?').run([about]);
        for (const [thread, account] of [
          ['thr_stays', ACCOUNT.mail],
          ['thr_going', ACCOUNT.going],
          ['thr_gone', 'acc_gone'],
        ] as const)
          openedFor(tx, thread, { channel: 'mail', account, threadId: 't', messageId: 'm' }, 0);
      });
      // Found for a run that nobody asks for after the restore.
      insert(d.store, 'cursors', [
        { account_id: 'aut:primary/morning', stream: 'wake:occ_due', position: '{}', created_at: 0 },
      ]);
      insert(d.store, 'push_tokens', [
        {
          ...{ device_id: d.phone.id, kind: 'alert', token: 'a-token', environment: 'sandbox', topic: 'x' },
          ...{ push_key: 'x', created_at: 0 },
        },
      ]);
    },
  });
  const { disk, key, set } = used;
  const post = postTool();
  const without = await spoilFiles(t, used);
  assert.ok(without.length > 0);
  const d = await onNewMac(t, newMac(t, { disk, key, set, without }), [says('Hello again.')], [post]);
  const { report } = await status(d);
  const check = (): void => {
    assert.deepEqual(rows(d, 'SELECT id FROM plan_leaves WHERE ended_at IS NULL'), []);
    assert.deepEqual(rows(d, 'SELECT state, count(*) FROM actions GROUP BY state ORDER BY state'), [
      ...['confirmed 1', 'expired 2', 'unconfirmed 1'],
    ]);
    assert.deepEqual(
      rows(d, "SELECT id, state, paused, generation FROM accounts WHERE kind <> 'provider' ORDER BY id"),
      [
        `${ACCOUNT.suite} needs_sign_in 0 5`,
        `${ACCOUNT.mail} needs_sign_in 1 5`,
        `${ACCOUNT.calendar} needs_sign_in 0 5`,
        `${ACCOUNT.slack} needs_sign_in 1 5`,
        `${ACCOUNT.telegram} needs_sign_in 0 5`,
        `${ACCOUNT.going} removing 0 5`,
      ],
    );
    assert.deepEqual(
      rows(
        d,
        "SELECT slug, enabled, approved_digest, next_due_at, json_extract(holds, '$[#-1].cause'), json_array_length(holds) FROM automations WHERE slug NOT IN ('week-ahead', 'morning-brief') ORDER BY slug",
      ),
      [...['held 1 d null restore 2', 'morning 1 d null restore 1']],
    );
    assert.deepEqual(rows(d, 'SELECT trigger_key, state FROM occurrences ORDER BY id'), [
      ...['due skipped', 'running skipped', 'done done'],
    ]);
    assert.deepEqual(rows(d, 'SELECT scope, state FROM grants ORDER BY id'), [
      'standing suspended',
      'task revoked',
    ]);
    // Whatever waited may have gone after the backup, and its card is to say so.
    assert.deepEqual(
      rows(d, "SELECT state, json_extract(context, '$.mayHaveGone') FROM drafts ORDER BY id"),
      ['expired 1', 'expired 1', 'handed_off null', 'sent null'],
    );
    assert.deepEqual(rows(d, 'SELECT account_id, position FROM cursors'), ['aut:primary/morning {"last":7}']);
    for (const table of ['breakers', 'cache', 'leases', 'push_tokens'])
      assert.deepEqual(rows(d, `SELECT * FROM ${table}`), [], table);
    assert.deepEqual(rows(d, "SELECT id FROM reservations WHERE state = 'held'"), []);
    // A chat opened for something of an account that is not there answers nothing any more, and its drafts stay the owner's.
    assert.deepEqual(rows(d, "SELECT key FROM meta WHERE key GLOB 'reply_to:*'"), ['reply_to:thr_stays']);
    assert.equal(rows(d, "SELECT key FROM meta WHERE key GLOB 'see_first:*'").length, 3);
    assert.equal(post.ran.length, 0);
  };
  check();
  assert.equal(report.expired, 2);
  assert.equal(report.unconfirmed.length, 1);
  assert.deepEqual(new Set(report.lost), new Set(without));
  assert.deepEqual([report.draftsExpired, report.automationsHeld, report.grantsSuspended.length], [2, 4, 1]);
  // A suite once, without its parts, and the key of the model.
  assert.equal(report.accountsToSignIn.length, 4);
  assert.ok(
    !report.accountsToSignIn.includes(ACCOUNT.mail) && !report.accountsToSignIn.includes(ACCOUNT.going),
  );
  const late = d.rows('SELECT name FROM system_jobs WHERE next_due_at <= ?', Date.now());
  assert.deepEqual(late, [], 'no job of the days between is made up for');

  const phone = await pairAgain(d, used.d.phone);
  // The page on the phone lists what waits for the owner, from the rows.
  const waits = await readRestore(phone);
  // Only there can the owner let everything go on, so it names what may have gone out and what is missing.
  assert.deepEqual([waits.unconfirmed, waits.lost], [1, without.length]);
  assert.deepEqual(new Set(waits.signIn.map((a) => a.id)), new Set(report.accountsToSignIn));
  assert.ok(waits.signIn.every((a) => a.name !== '' && a.line !== ''));
  assert.deepEqual(
    waits.grants.map((g) => [g.grantId, g.scope]),
    [[report.grantsSuspended[0], 'standing']],
  );
  assert.deepEqual(waits.automations, [
    { bot: 'primary', slug: 'held', alsoStopped: true },
    { bot: 'primary', slug: 'morning', alsoStopped: false },
    { bot: 'primary', slug: 'morning-brief', alsoStopped: true },
    { bot: 'primary', slug: 'week-ahead', alsoStopped: true },
  ]);
  assert.deepEqual(new Set(waits.settings.map((s) => s.id)), new Set(report.settingsToSign));
  await resume(phone);
  await rested(Object.assign(d, { phone }));
  check();
});

test('restore.epoch_fresh: one set restored twice gives two epochs and two installs, and knows what each had revoked', async (t) => {
  const used = await usedDaemon(t, {
    // Else the first set after a restore takes its place, as of one day the newest stays.
    after: async (d) => {
      const [{ name = '' } = {}] = d.host.port('backupService').status().sets;
      await d.mac.call('daemon.backup_keep', { set: name, keep: true });
    },
  });
  const { disk, key, set } = used;
  const first = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const one = (await status(first)).report;
  const phone = await pairAgain(first, used.d.phone);
  await rested(Object.assign(first, { phone }));
  // In between the owner loses another phone.
  const lost = await first.clients.device('phone').pair(first.host.port('pairing').begin().qr);
  await phone.change('POST', `/devices/${lost.id}/revoke`);
  await first.host.port('backupService').idle();
  await first.stop();
  assert.ok(setsIn(disk).includes(set) && setsIn(disk).length === 2);

  const second = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const two = (await status(second)).report;
  assert.ok(two.epoch > one.epoch, `${two.epoch} after ${one.epoch}`);
  assert.notEqual(two.installId, one.installId);
  assert.equal(
    two.checks.every((c) => c.ok),
    true,
  );
  const thief = second.clients.device('phone');
  thief.sign = lost.sign;
  const { qr } = second.host.port('pairing').begin();
  await assert.rejects(thief.pair(qr, { rePair: { deviceId: lost.id, epoch: lost.epoch } }));
  // What the host in between has signed still counts, though its key is gone.
  const proven = second.host.port('ledgerPort').since(0, 100, 100);
  assert.deepEqual(new Set(proven.map((e) => e.id)), new Set([lost.id, used.stolen.id]));
  const former = JSON.parse(
    String(second.rows("SELECT value FROM meta WHERE key = 'former_identity_keys'")[0]?.['value']),
  ) as string[];
  assert.ok(
    former.includes(first.host.port('identity').publicKey()),
    'also after the next damage of the file',
  );
  assert.ok(former.includes(used.d.host.port('identity').publicKey()));
  const back = await pairAgain(second, phone);
  assert.ok(back.snapshots.length === 1);
});

test('restore.link: a new Mac is found over the free relay too, for ours does not know its new key', async (t) => {
  const { d: old, disk, key, set } = await usedDaemon(t, { before: onlyOurRelay });
  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const phone = await pairAgain(d, old.phone);
  const link = await phone.call('GET', '/link');
  assert.deepEqual([link['choice'], link['rev']], ['auto', 3]);
  assert.deepEqual(link['relays'], [
    { kind: 'free', url: 'https://free.example/' },
    { kind: 'own', url: 'https://relay.example/' },
  ]);
});

test('restore.no_ledger_local: without the ledger nothing goes on until every device has said what it knows or is given up', async (t) => {
  const used = await usedDaemon(t);
  const { disk, key, set } = used;
  rmSync(join(disk, 'ledger.age'));
  const mac = newMac(t, { disk, key, set, minEpoch: 4_000_000_000 });
  const d = await onNewMac(t, mac, [says('Here I am.')]);
  const { report } = await status(d);
  assert.equal(report.epoch, 4_000_000_001, 'above what Xinu Host has seen');
  assert.equal(report.ledgerCopy, 'missing');
  assert.deepEqual(
    report.checks.filter((c) => !c.ok && c.name !== 'first_set').map((c) => c.name),
    ['ledger'],
  );
  const phone = await pairAgain(d, used.d.phone);
  // Two more were in the set: the phone that is gone, and the one that signs for the test.
  await assert.rejects(resume(phone), (e: { answer: { body: { details?: { reason?: string } } } }) => {
    assert.equal(e.answer.body.details?.reason, 'ledger_missing');
    return true;
  });
  assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
  await assert.rejects(d.mac.call('daemon.resume', {}));
  const others = d.rows("SELECT id FROM devices WHERE state = 'revoked' AND id <> ?", used.d.phone.id);
  assert.equal(others.length, 2);
  for (const { id } of others) await phone.change('POST', `/devices/${String(id)}/revoke`);
  assert.deepEqual(await resume(phone), { paused: false });
  assert.equal(d.script.seen.length, 0);
});

test('restore.no_ledger_local: a device that was heard after one restore is asked again after each later one', async (t) => {
  const used = await usedDaemon(t);
  let d = await onNewMac(t, newMac(t, used), []);
  let phone = await pairAgain(d, used.d.phone);
  // The second time it has been heard twice with the same key, and neither of the two counts for the third.
  for (const round of ['one', 'two']) {
    await rested(Object.assign(d, { phone }));
    await phone.change('POST', '/backup/run', {});
    await rested(d);
    await d.host.port('backupService').idle();
    await d.stop();

    // What it removed from here on, only that phone knows.
    rmSync(join(used.disk, 'ledger.age'));
    const set = setsIn(used.disk).at(-1) ?? '';
    d = await onNewMac(t, newMac(t, { ...used, set }), []);
    const { report } = await status(d);
    assert.deepEqual([report.ledgerCopy, report.devicesRevoked], ['missing', 1], round);
    await d.mac.call('daemon.restore_seen', { epoch: report.epoch });
    await assert.rejects(d.mac.call('daemon.resume', {}), /Pair one device again/, round);
    phone = await pairAgain(d, phone);
    await d.mac.call('daemon.resume', {});
  }
});

test('restore.no_ledger_local: another restore from the same place asks the devices too, until all have been heard', async (t) => {
  const used = await usedDaemon(t, {
    after: async (d) => {
      const [{ name = '' } = {}] = d.host.port('backupService').status().sets;
      await d.mac.call('daemon.backup_keep', { set: name, keep: true });
    },
  });
  const { disk, key, set } = used;
  rmSync(join(disk, 'ledger.age'));
  const awaited = (d: WholeDaemon): string[] =>
    JSON.parse(String(d.rows("SELECT value FROM meta WHERE key = 'ledger_waits'")[0]?.['value'])) as string[];
  const lacks = async (): Promise<unknown> => {
    const text = Buffer.from(await openBytes(join(disk, 'claim.age'), key, 1e6)).toString();
    return (JSON.parse(text.split('\n')[0] ?? '') as { lacks?: true }).lacks;
  };
  /** Restores, and stays paused with the first set of the new Mac made. */
  const back = async (from: string): Promise<WholeDaemon> => {
    const d = await onNewMac(t, newMac(t, { disk, key, set: from }), []);
    assert.equal((await status(d)).report.ledgerCopy, 'missing', from);
    await d.host.port('backupService').idle();
    assert.equal(await lacks(), true, from);
    await assert.rejects(d.mac.call('daemon.resume', {}));
    return d;
  };
  const first = await back(set);
  const devices = awaited(first);
  assert.equal(devices.length, 3);
  await first.stop();
  assert.ok(existsSync(join(disk, 'ledger.age')), 'the new Mac wrote one of its own');

  // Its own set knows no device but as one that is awaited.
  const made = setsIn(disk).at(-1) ?? '';
  assert.notEqual(made, set);
  const second = await back(made);
  assert.deepEqual(awaited(second), devices);
  await second.stop();

  // The older one again, and now they are heard or given up.
  const third = await back(set);
  assert.deepEqual(awaited(third), devices);
  const phone = await pairAgain(third, used.d.phone);
  for (const id of devices.filter((one) => one !== used.d.phone.id))
    await phone.change('POST', `/devices/${id}/revoke`);
  assert.deepEqual(await resume(phone), { paused: false });
  await phone.change('POST', '/backup/run', {});
  await rested(Object.assign(third, { phone }));
  assert.equal(await lacks(), undefined);
});
