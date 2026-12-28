import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { documentsModule } from '../../src/documents/module.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import type { FakeSheet } from '../support/fake-sheets.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { newMac, step3 } from '../support/new-mac.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  type SheetsWorld,
  connectSheets,
  connectSheetsAgain,
  sheetsWorld,
} from '../support/sheets-daemon.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested, resume } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { PRICES, resultsIn, says } from '../documents/support/killed.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { calls } from '../documents/support/talk.ts';

// An edit of a sheet went out, and nobody has seen what came of it. Then the data comes back from a backup, or the talk
// is purged. The sheet is at the service and knows nothing of either.

const [MILK, TWICE] = ['Add milk for 3.', 'Yes, I want milk in there twice.'];
const [JAM, BOTH] = ['Add jam for 2.', 'Add both rows.'];
const source = { fileId: 'prices-of-spring' };
const append = {
  ...{ op: 'append', table: { sheet: 'Data', range: 'A1:B3', headerRows: 1 } },
  rows: [{ Item: 'Milk', Price: { n: '3' } }],
};
const plain = (x: string): string => x.replaceAll('\\', '');

/** Reads the sheet and adds the row, and once more with the name of the edit before when the owner wants that. */
const turns = (seen: Seen): Turn => {
  const [described, ...edits] = resultsIn(seen).map(plain);
  if (described === undefined) return calls('sheet', { op: 'describe', source });
  const request = JSON.stringify(seen.blocks);
  const isTwice = request.includes(TWICE);
  if (edits.length >= (isTwice ? 2 : 1)) return says('I have said what I know of it.');
  const [, baseTag = ''] = /"tag":"([0-9a-f]{64})"/.exec(described) ?? [];
  const replay = /Repeat ((?:dce|act)_\w{26})/.exec(request)?.[1];
  const [, again = replay] = /again: "(\w+)"/.exec(edits.at(-1) ?? '') ?? [];
  const more = again === undefined ? {} : { again };
  const jam = { Item: 'Jam', Price: { n: '2' } };
  const rows = request.includes(BOTH) ? [...append.rows, jam] : request.includes(JAM) ? [jam] : append.rows;
  return calls('sheet', { op: 'edit', source, baseTag, changes: [{ ...append, rows }], ...more });
};
const toldBy = (d: WholeDaemon): string => plain(resultsIn(d.script.seen.at(-1)).at(-1) ?? '');
const milk = (sheet: FakeSheet): number => sheet.column('A').filter((v) => v === 'Milk').length;

type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;
const withSheets = (web: FixtureWeb): Options => ({
  ...{ web, rules: mayConnect },
  swap: (m, folder) =>
    m.name === 'documents'
      ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
      : m,
});

interface Unseen {
  d: WholeDaemon;
  web: FixtureWeb;
  world: SheetsWorld;
  sheet: FakeSheet;
  account: string;
  key: KeyBundle;
  disk: string;
  /** The action of the edit. */
  id: string;
  /** From now on the sheet can be read again. */
  opens: () => void;
  shutsAfterWrite: () => void;
}
/** The row is in the sheet, and the service answered nothing any more once it had taken it. */
async function unseen(t: TestContext): Promise<Unseen> {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const sheet = world.sheets.add({ id: source.fileId, name: 'Prices' });
  sheet.page('Data', PRICES);
  let [isShut, isOver] = [false, false];
  world.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'after') isShut = !isOver;
    return isShut && r.method === 'GET' ? { status: 500, body: '' } : null;
  };
  const d = await wholeDaemon(t, turns, {
    ...withSheets(web),
    backup: { root: disk, key: JSON.stringify(key) },
  });
  const account = await connectSheets(d, world);
  assert.equal(await d.ask(await d.thread(), MILK), 'outcome_unknown');
  const [action] = d.rows("SELECT id FROM actions WHERE state = 'unconfirmed'");
  assert.deepEqual([sheet.batches.length, milk(sheet)], [1, 1]);
  const id = String(action?.['id']);
  return {
    d,
    web,
    world,
    sheet,
    account,
    key,
    disk,
    id,
    opens: () => void ([isShut, isOver] = [false, true]),
    shutsAfterWrite: () => void (isOver = false),
  };
}
const stateOf = (d: WholeDaemon, id: string): unknown =>
  d.rows('SELECT state FROM actions WHERE id = ?', id)[0]?.['state'];

async function restored(t: TestContext, x: Unseen, set: string, isOld = false): Promise<WholeDaemon> {
  const { d, web, world, account, key, disk, opens } = x;
  await d.stop();
  opens();

  const mac = newMac(t, { disk, key, set });
  if (isOld) {
    // As a set of an earlier version has it.
    await step3(mac);
    const db = new DatabaseSync(dataDir(mac.root).database);
    db.exec('DELETE FROM doc_edits');
    db.close();
  }
  const n = await wholeDaemon(t, turns, {
    ...withSheets(web),
    backup: { root: disk, key: mac.secrets['backup.key'] ?? '' },
    again: { root: mac.root, secrets: mac.secrets },
  });
  n.phone.sign = d.phone.sign;
  await n.phone.pair(n.host.port('pairing').begin().qr, {
    rePair: { deviceId: d.phone.id, epoch: d.phone.epoch },
  });
  await n.phone.call('POST', '/sync/ledger', { entries: [] });
  await n.phone.snapshot();
  await resume(n.phone);
  n.signIn();
  for (const name of ['connections', 'cloud-files', 'documents'])
    assert.equal(await n.host.need(name), 'ready', n.lines.slice(-8).join(''));
  await connectSheetsAgain(n, world, account);
  return n;
}

for (const used of [false, true])
  test(`restore.online_edits: a backup after a successful look keeps the repeat ${used ? 'used' : 'open'}`, async (t) => {
    const x = await unseen(t);
    const { d, sheet, key, disk, id } = x;
    x.opens();
    assert.equal((await d.host.port('effects').reconcile(id)).state, 'confirmed');
    const edit = String(d.rows('SELECT id FROM doc_edits WHERE action_id = ?', id)[0]?.['id']);
    if (used) {
      assert.equal(await d.ask(await d.thread(), TWICE), 'succeeded');
      assert.equal(milk(sheet), 2, toldBy(d));
    }
    await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    await rested(d);
    await d.host.port('backupService').idle();
    const [set = ''] = setsIn(disk);
    const n = await restored(t, x, set);
    assert.equal(stateOf(n, id), 'confirmed');
    if (used) {
      assert.equal(await n.ask(await n.thread(), `Repeat ${edit}`), 'succeeded');
      assert.deepEqual([sheet.batches.length, milk(sheet)], [2, 2], toldBy(n));
      assert.match(toldBy(n), /nothing to repeat/);
    }
    assert.equal(await n.ask(await n.thread(), MILK), 'succeeded');
    const expected = used ? 3 : 1;
    assert.deepEqual([sheet.batches.length, milk(sheet)], [expected, expected], toldBy(n));
    if (!used) assert.match(toldBy(n), /again: "dce_\w{26}"/);
  });

for (const isOld of [false, true])
  test(`restore.online_edits: after a restore ${isOld ? 'from a set without its row ' : ''}an edit that nobody has seen is not told as not done, and its rows do not go in twice`, async (t) => {
    const x = await unseen(t);
    const { d, sheet, key, disk, id } = x;
    const [row] = d.rows('SELECT earlier FROM doc_edits');
    const bytes = String(row?.['earlier']);
    await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    await rested(d);
    await d.host.port('backupService').idle();
    const [set = ''] = setsIn(disk);
    const opened = await openSet(t, disk, key, set);
    const kept = opened.db((db) => [
      db
        .prepare('SELECT action_id, earlier FROM doc_edits')
        .all()
        .map((r) => ({ ...r })),
      db.prepare('SELECT count(*) AS n FROM blobs WHERE sha256 = ?').get(bytes)?.['n'],
    ]);
    assert.deepEqual(kept, [[{ action_id: id, earlier: null }], 0], 'its lines, and not the file as it was');
    const n = await restored(t, x, set, isOld);
    assert.equal(stateOf(n, id), 'unconfirmed');
    // "Check again" on the card: nothing here knows of the edit any more, which is no proof that it was not done.
    if (isOld) assert.equal((await n.host.port('effects').reconcile(id)).state, 'unconfirmed');

    const thread = await n.thread();
    assert.equal(await n.ask(thread, MILK), 'succeeded');
    assert.deepEqual([sheet.batches.length, milk(sheet)], [1, 1], toldBy(n));
    const refused = isOld
      ? /nobody knows what it did.*look whether it is there.*again: "act_\w{26}"/
      : /looked up, and it is there.*again: "dce_\w{26}"/;
    assert.match(toldBy(n), refused);
    // The look by its own places says that the row is there, and without them nobody ever says that it is not.
    assert.equal(stateOf(n, id), isOld ? 'unconfirmed' : 'confirmed');

    assert.equal(await n.ask(thread, TWICE), 'succeeded');
    assert.deepEqual([sheet.batches.length, milk(sheet)], [2, 2], toldBy(n));
    if (isOld) {
      await purgeThread(n, thread);
      assert.equal(await n.ask(await n.thread(), `Repeat ${id}`), 'succeeded');
      assert.deepEqual([sheet.batches.length, milk(sheet)], [2, 2], toldBy(n));
      assert.match(toldBy(n), /nothing to repeat/);
    }
  });

test('online.repeat: naming just the last of two recovered appends cannot repeat both', async (t) => {
  const x = await unseen(t);
  const { d, sheet, id } = x;
  x.opens();
  assert.equal((await d.host.port('effects').reconcile(id)).state, 'confirmed');
  x.shutsAfterWrite();
  assert.equal(await d.ask(await d.thread(), JAM), 'outcome_unknown');
  x.opens();
  const [first, last] = d.rows('SELECT id, action_id FROM doc_edits ORDER BY created_at, id');
  assert.equal(first?.['action_id'], id);
  assert.equal((await d.host.port('effects').reconcile(String(last?.['action_id']))).state, 'confirmed');
  assert.equal(await d.ask(await d.thread(), `${BOTH} Repeat ${String(last?.['id'])}`), 'succeeded');
  assert.equal(sheet.batches.length, 2, toldBy(d));
  assert.match(toldBy(d), /more than one earlier edit/);
  for (const [order, edit] of [
    [MILK, first],
    [JAM, last],
  ] as const) {
    assert.equal(await d.ask(await d.thread(), order), 'succeeded');
    assert.ok(toldBy(d).includes(`again: "${String(edit?.['id'])}"`), toldBy(d));
  }
  assert.equal(sheet.batches.length, 2);
});

async function purgeThread(d: WholeDaemon, thread: string): Promise<void> {
  const refs = d.rows('SELECT id FROM messages WHERE thread_id = ?', thread).map((r) => String(r['id']));
  assert.ok(refs.length > 0);
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await d.host.port('purger').idle();
  assert.equal(d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length, 1);
}

test('online.repeat: purging the second conversation leaves the first edit used', async (t) => {
  const { d, sheet, id, opens } = await unseen(t);
  opens();
  assert.equal((await d.host.port('effects').reconcile(id)).state, 'confirmed');
  const edit = String(d.rows('SELECT id FROM doc_edits WHERE action_id = ?', id)[0]?.['id']);
  const content = () =>
    d.rows("SELECT id, path, diff, earlier, json_remove(online, '$.isRepeated') AS detail FROM doc_edits");
  const before = content();
  const second = await d.thread();
  const repeat = `Repeat ${edit}`;
  assert.equal(await d.ask(second, repeat), 'succeeded');
  assert.equal(milk(sheet), 2, toldBy(d));
  await purgeThread(d, second);
  assert.deepEqual(content(), before, 'none of the second conversation was kept with the first edit');
  assert.equal(await d.ask(await d.thread(), repeat), 'succeeded');
  assert.deepEqual([sheet.batches.length, milk(sheet)], [2, 2], toldBy(d));
  assert.match(toldBy(d), /nothing to repeat/);
});

test('purge.online_edits: with the talk goes the edit that nobody has seen, and its action stays as not known', async (t) => {
  const { d, sheet, id, opens } = await unseen(t);
  opens();
  /** How many edits there are, and whether the action still says what it was. */
  const left = (): unknown[] => [
    d.rows('SELECT count(*) AS n FROM doc_edits')[0]?.['n'],
    d.rows("SELECT target ->> '$.purged' IS NULL AS n FROM actions WHERE id = ?", id)[0]?.['n'],
  ];
  // It breaks off once, right before the rows are gone for good.
  let isBroken = false;
  watchFaults((point) => {
    if (point !== 'purge_before_rows_commit' || isBroken) return;
    isBroken = true;
    throw new Error('broken by the test');
  });
  t.after(() => watchFaults(null));
  const refs = d.rows('SELECT id FROM messages').map((m) => String(m['id']));
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  const purger = d.host.port('purger');
  await purger.idle();
  assert.deepEqual([isBroken, left()], [true, [1, 1]], 'neither goes without the other');
  await purger.resume();
  assert.equal(d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length, 1);
  assert.deepEqual(left(), [0, 0], 'both have gone');
  // Nobody can look for it any more, and that it left no trace here is no proof that it was not done.
  assert.equal((await d.host.port('effects').reconcile(id)).state, 'unconfirmed');
  const notices = d.rows("SELECT body FROM cards WHERE kind = 'notice'").map((c) => String(c['body']));
  assert.ok(
    notices.some((b) => b.includes('Nobody knows whether')),
    notices.join('\n'),
  );
  assert.ok(!notices.some((b) => b.includes('outcome_not_done')), notices.join('\n'));
  assert.equal(milk(sheet), 1);
});
