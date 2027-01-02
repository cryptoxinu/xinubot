import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { RestoreAnswer, RestoreView } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { AccountNote } from '../../src/restore/journal.ts';
import { RestoreFiles, isPast } from '../../src/restore/journal.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { partsOf, snapshotOf } from '../../src/restore/fetch.ts';
import { restoresIn } from '../../src/restore/restored.ts';
import { openOf } from '../../src/store/index.ts';
import { asideOf } from '../../src/update/aside.ts';
import { isReadable } from '../../src/update/snapshot.ts';
import { type NewMac, step3 } from '../support/new-mac.ts';
import { putFact } from '../support/put-bot.ts';
import { ACCOUNT, accountRow, insert } from '../support/seed-rows.ts';
import { until } from '../support/scripted-client.ts';
import {
  onlyOurRelay,
  postTool,
  resumeUnread,
  says,
  tryRestore,
  usedDaemon,
} from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** What L33 leaves before it changes the program. */
async function snapshot(d: WholeDaemon): Promise<void> {
  const to = snapshotOf(d.root);
  mkdirSync(to.blobs, { recursive: true, mode: 0o700 });
  await d.store.snapshotInto(to.database);
  const home = d.rows("SELECT value FROM meta WHERE key = 'home_commit'")[0]?.['value'];
  writeFileSync(to.pack, await d.host.port('homeRepo').exportAt(String(home)));
  cpSync(join(d.root, 'blobs'), to.blobs, { recursive: true });
  writeFileSync(to.about, JSON.stringify({ at: Date.now() }));
}

const part = { connection: { suite: ACCOUNT.suite, inForce: 1 } };
const slot = (n: number): object => ({ connection: { inForce: n } });
const fact = 'fct_00000000000000000000000001';

/** Five connections before an update, what became of them after it, and the update taken back. */
async function takenBack(t: TestContext, readable: boolean) {
  let notes: AccountNote[] = [];
  const used = await usedDaemon(t, {
    async before(d) {
      await onlyOurRelay(d);
      insert(d.store, 'accounts', [
        accountRow(ACCOUNT.suite, 'suite', slot(1)),
        accountRow(ACCOUNT.mail, 'mail', part),
        accountRow(ACCOUNT.calendar, 'calendar', part),
        accountRow(ACCOUNT.slack, 'slack', slot(1)),
        accountRow(ACCOUNT.telegram, 'telegram', slot(1)),
      ]);
    },
    async after(d) {
      d.store.tx((tx) =>
        putFact(tx, {
          id: fact,
          scope: 'owner',
          space: null,
          subject: 'meeting',
          value: 'noon',
          since: 1,
        }),
      );
      await snapshot(d);
      d.store.tx((tx) => {
        const { db } = openOf(tx);
        const run = (sql: string, ...p: string[]): void => void db.prepare(sql).run(p);
        run('UPDATE accounts SET paused = 1 WHERE id = ?', ACCOUNT.telegram);
        run('UPDATE accounts SET binding = 2, generation = 9 WHERE id = ?', ACCOUNT.suite);
        run('DELETE FROM accounts WHERE id IN (?, ?)', ACCOUNT.calendar, ACCOUNT.slack);
      });
      insert(d.store, 'accounts', [accountRow(ACCOUNT.later, 'mail', slot(1))]);

      notes = d
        .rows('SELECT id, state, paused, binding, generation, config FROM accounts ORDER BY id')
        .map((r) => {
          const { connection } = JSON.parse(String(r['config'])) as { connection?: { suite?: string } };
          return {
            ...{ id: String(r['id']), state: r['state'] as 'ok', paused: r['paused'] === 1 },
            ...{ binding: Number(r['binding']), generation: Number(r['generation']) },
            ...(r['id'] === ACCOUNT.suite ? { inForce: 2 } : {}),
            ...(connection?.suite === undefined ? {} : { suite: connection.suite }),
          };
        });
    },
  });
  const { d: old, disk, key } = used;
  const files = new RestoreFiles(old.root);
  files.write({
    ...{ v: 1, kind: 'rollback', set: 'before-update', minEpoch: 2, startedAt: 5, step: 'begun' },
    accounts: readable ? notes : null,
  });
  const signIn = (id: string): [string, string] => [
    `connector.${id}`,
    JSON.stringify({ entered: { a: 'b' } }),
  ];
  const secrets = Object.fromEntries([...old.mac.secrets, ...[ACCOUNT.telegram, ACCOUNT.later].map(signIn)]);
  const mac: NewMac = { root: old.root, files, secrets, backup: { root: disk, data: old.root } };
  return { used, mac, disk, key };
}
const again = (t: TestContext, mac: NewMac, o: { key: unknown; disk: string }) =>
  wholeDaemon(t, [says('Back again.')], {
    ...{ tools: [postTool()], backup: { root: o.disk, key: JSON.stringify(o.key) } },
    again: { root: mac.root, secrets: mac.secrets },
  });
const restores = (d: WholeDaemon) => d.store.readTx(restoresIn);
const accounts = (d: WholeDaemon): string[] =>
  d
    .rows(
      `SELECT id, state, paused, binding, generation, json_extract(config, '$.connection.inForce') AS slot,
         json_extract(config, '$.connection.localOnly') AS local, json_extract(config, '$.connection.slotsUnknown') AS unknown
       FROM accounts WHERE kind <> 'provider' ORDER BY id`,
    )
    .map((r) => Object.values(r).map(String).join(' '));

async function refusedInPlace(mac: NewMac, reason: string): Promise<void> {
  const { root, files } = mac;
  const journal = files.journal();
  assert.ok(journal !== null);
  const database = join(root, 'xinu.db');
  const before = readFileSync(database);
  const note = join(root, 'home', 'kept.txt');
  writeFileSync(note, 'after the snapshot');
  await assert.rejects(step3(mac), { details: { reason } });
  assert.deepEqual(files.journal(), { ...journal, error: reason });
  assert.ok(readFileSync(database).equals(before));
  assert.equal(readFileSync(note, 'utf8'), 'after the snapshot');
  assert.equal(existsSync(asideOf(root, String(journal.startedAt))), false);
}

test('rollback: a fact changed after verification leaves the installation in place', async (t) => {
  const { mac } = await takenBack(t, true);
  const killed = await tryRestore(t, mac, { XINU_FAULT: 'before_restore_placed:1' });
  assert.equal(killed.signal, 'SIGKILL', killed.lines.slice(-4).join('\n'));
  assert.equal(mac.files.journal()?.step, 'verified');
  const path = partsOf(mac.files.staging).database;
  const db = new DatabaseSync(path);
  try {
    const changed = db.prepare('UPDATE facts SET confidence = 0.5 WHERE id = ?').run(fact);
    assert.equal(changed.changes, 1);
  } finally {
    db.close();
  }
  assert.equal(isReadable(path), true);
  assert.notEqual(sha256Hex(readFileSync(path)), mac.files.found().database);
  await refusedInPlace(mac, 'journal_damaged');
});

for (const step of ['begun', 'verified'] as const) {
  test(`rollback: a conflicting migration at ${step} leaves the installation in place`, async (t) => {
    const { mac } = await takenBack(t, true);
    const { root, files } = mac;
    if (step === 'verified') {
      const killed = await tryRestore(t, mac, { XINU_FAULT: 'before_restore_placed:1' });
      assert.equal(killed.signal, 'SIGKILL', killed.lines.slice(-4).join('\n'));
    }
    const journal = files.journal();
    assert.ok(journal !== null && journal.step === step);
    const path = step === 'begun' ? snapshotOf(root).database : partsOf(files.staging).database;
    const db = new DatabaseSync(path);
    try {
      const changed = db.prepare("UPDATE meta SET value = ? WHERE key = 'migration:75'").run('b'.repeat(64));
      assert.equal(changed.changes, 1);
    } finally {
      db.close();
    }
    // A different build verified these very bytes before the interruption.
    if (step === 'verified') files.writeFound({ ...files.found(), database: sha256Hex(readFileSync(path)) });
    await refusedInPlace(mac, 'schema_newer');
  });
}

test('rollback.connections: the phone stays paired, what was revoked stays so, and each connection is as it was a moment ago', async (t) => {
  const { used, mac, disk, key } = await takenBack(t, true);
  const ledger = readFileSync(join(mac.root, 'ledger', 'revocations.jsonl'), 'utf8');
  // Killed between two files, where the old database is gone and the new home/ is not in place yet.
  const killed = await tryRestore(t, mac, { XINU_FAULT: 'after_restore_file:1' });
  assert.equal(killed.signal, 'SIGKILL', killed.lines.slice(-4).join('\n'));
  const j = mac.files.journal();
  assert.ok(j !== null && isPast(j, 'verified'));
  const d = await again(t, mac, { key, disk });
  assert.deepEqual(accounts(d), [
    `${ACCOUNT.suite} ok 0 2 10 2 null null`,
    `${ACCOUNT.mail} ok 0 1 5 1 null null`,
    // The part that was taken out of the suite is gone, and nothing is asked of the service.
    `${ACCOUNT.slack} removing 0 1 5 1 1 null`,
    `${ACCOUNT.telegram} ok 1 1 5 1 null null`,
  ]);
  const report = d.rows("SELECT value FROM meta WHERE key = 'paused'");
  assert.equal(report[0]?.['value'], '1');
  const { report: said } = (await d.mac.call('daemon.restore_status', {})) as unknown as {
    report: RestoreReport;
  };
  assert.deepEqual([said.kind, said.devicesRevoked, said.replayed], ['rollback', 0, 1]);
  // What was connected after the update has no row any more. The owner is told, and its sign-in is to go.
  assert.deepEqual(said.accountsToSignIn, [ACCOUNT.later]);
  const signedIn = (): string[] => [...d.mac.secrets.keys()].filter((name) => name.startsWith('connector.'));
  const isOrdered = (): boolean => d.rows("SELECT 1 FROM meta WHERE key = 'connections_left'").length === 1;
  assert.ok(isOrdered(), 'nothing works before the owner goes on, and the order stands until then');
  assert.equal(readFileSync(join(mac.root, 'ledger', 'revocations.jsonl'), 'utf8'), ledger);
  // The snapshot is still there, so that a kill had something to go on with.
  assert.ok(readFileSync(snapshotOf(mac.root).database).length > 0);

  // The owner's phone needs no pairing; the other one had been revoked after the copy was made.
  const phone = Object.assign(d.phone, {
    ...{ sign: used.d.phone.sign, approve: used.d.phone.approve, id: used.d.phone.id },
    daemonPub: used.d.phone.daemonPub,
  });
  await phone.snapshot();
  // The link key is the same, so our relay knows this Mac as before.
  assert.equal((await phone.call('GET', '/link'))['choice'], 'own');
  // It is no restore of a backup: nothing is asked and nothing said of one, and the owner goes on with one tap (R-542).
  const shown = async (): Promise<RestoreView | undefined> =>
    ((await phone.call('GET', '/restore')) as unknown as RestoreAnswer).restore;
  const view = await shown();
  assert.deepEqual([view?.id, view?.kind, view?.seen, view?.paused], [said.epoch, 'rollback', true, true]);
  assert.equal(
    ((await d.mac.call('daemon.restore_status', {})) as unknown as { state: string }).state,
    'none',
  );
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE body LIKE '%restore_report%'"), []);
  await assert.rejects(phone.change('POST', '/restore/seen', { restore: said.epoch }), { code: 'not_found' });
  await d.mac.call('daemon.resume', {});
  // Of itself this part begins within the first minute.
  assert.equal(await d.host.need('connections'), 'ready');
  assert.ok(!isOrdered(), 'the sign-in that nobody has goes');
  assert.deepEqual(signedIn(), [`connector.${ACCOUNT.telegram}`]);
  await phone.change('POST', '/pause', {});
  assert.deepEqual(await resumeUnread(phone), { paused: false });

  // One of a backup from before it, which nobody has read, is asked about all the same.
  await phone.change('POST', '/pause', {});
  const [back] = restores(d);
  assert.ok(back !== undefined);
  const before = { ...back, kind: 'restore', epoch: back.epoch - 1, setAt: back.setAt - 1 };
  d.store.tx((tx) =>
    openOf(tx)
      .db.prepare("UPDATE meta SET value = ? WHERE key = 'restored_from'")
      .run([JSON.stringify([before, back])]),
  );
  // As after every restore, the phone first sends what it knows.
  await phone.call('POST', '/sync/ledger', { entries: [] });
  const older = await shown();
  assert.deepEqual([older?.id, older?.kind, older?.seen], [before.epoch, 'restore', false]);
  await assert.rejects(resumeUnread(phone), /restore_unread/);
  await assert.rejects(phone.change('POST', '/restore/seen', { restore: back.epoch }), { code: 'conflict' });
  await phone.change('POST', '/restore/seen', { restore: before.epoch });
  assert.deepEqual(await resumeUnread(phone), { paused: false });
  assert.equal((await shown())?.kind, 'rollback');
  assert.equal(d.rows('SELECT state FROM devices WHERE id = ?', used.stolen.id)[0]?.['state'], 'revoked');
  // The way back itself is over, and the first set of what it brought comes apart from it.
  assert.equal(mac.files.journal(), null);
  const isSet = (): boolean =>
    mac.files.report<RestoreReport>()?.checks.some((c) => c.name === 'first_set' && c.ok) === true;
  await until(() => isSet() && !mac.files.owesSet(), 'the first set');
});

test('rollback.connections: without a word of the database that is left behind, each asks for a sign-in and no slot is guessed', async (t) => {
  const { mac, disk, key } = await takenBack(t, false);
  const d = await again(t, mac, { key, disk });
  assert.deepEqual(accounts(d), [
    `${ACCOUNT.suite} needs_sign_in 0 1 5 1 null 1`,
    `${ACCOUNT.mail} needs_sign_in 0 1 5 1 null 1`,
    `${ACCOUNT.calendar} needs_sign_in 0 1 5 1 null 1`,
    `${ACCOUNT.slack} needs_sign_in 0 1 5 1 null 1`,
    `${ACCOUNT.telegram} needs_sign_in 0 1 5 1 null 1`,
  ]);
});
