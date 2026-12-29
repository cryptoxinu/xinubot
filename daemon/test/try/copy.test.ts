import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { putMeta } from '../../src/backup/claim.ts';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { WorkRows } from '../../src/desk/work-rows.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { NONE } from '../../src/tools/labels.ts';
import { type CopyParts, copyForTry, speaksAs } from '../../src/try/copy.ts';
import { TRY_MS, TryFolder } from '../../src/try/folder.ts';
import { noRoom } from '../../src/try/room.ts';
import { GOES } from '../../src/try/strip.ts';
import { until } from '../support/model-lab.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const TOKEN = 'c0ffee'.repeat(10);
const NOW = 1_800_000_000_000;
const ID = '0a1b2c3d';

const inventory = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/schema/store.json'), 'utf8'),
) as { tables: Record<string, { columns: Record<string, unknown> }> };

/** The bots of a new installation come a moment after the way in. */
const hasBots = (d: WholeDaemon): Promise<void> =>
  until('the bots', () => d.rows("SELECT 1 FROM meta WHERE key = 'home_commit'").length > 0);
/** As the real daemon makes one, with something else in the place of a part. */
async function copied(t: TestContext, d: WholeDaemon, more: Partial<CopyParts> = {}): Promise<TryFolder> {
  const { host, store, root } = d;
  const folder = new TryFolder(root);
  const worker = new WorkerLink();
  t.after(() => worker.end());
  await copyForTry({
    ...{ folder, id: ID, blobs: dataDir(root).blobs, store, worker, now: NOW, model: false },
    ...{ version: '1.0.0', by: '1.0.0', goesOn: () => true, room: () => Promise.resolve() },
    history: (commit) => host.port('homeRepo').exportAt(commit),
    edits: () => host.port('homeRepo').outsideEdits(),
    missing: () => Promise.resolve('lost'),
    ...more,
  });
  return folder;
}
/** Every file below a folder, whole. */
const filesIn = (folder: string): Buffer[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path));

test('try.stripped: every column that can hold a key is in a table that goes, or is known to open nothing', () => {
  // The names of things, digests such as `app_key`, and signatures of the owner, which prove a rule and open nothing
  // without their key.
  const HARMLESS =
    /^(?:key|key_id|sign_key_id|target_key|idempotency_key|title_key|next_key|trigger_key|dedupe_key|app_key|signature|with_signature|tokens|most_tokens_a_byte)$/;
  // `strip` writes these anew.
  const ANEW = ['devices.sign_pub', 'devices.link_pub', 'accounts.identity_key'];
  // The half that everybody may know. It proves what the owner has signed, and signs nothing.
  const PUBLIC = ['approval_keys.pub'];
  const open = Object.entries(inventory.tables).flatMap(([table, { columns }]) =>
    Object.keys(columns)
      .filter((c) => /token|secret|key|sealed|envelope|wrap|pub$|signature|password|credential/.test(c))
      .filter((c) => !HARMLESS.test(c) && !(table in GOES))
      .map((c) => `${table}.${c}`),
  );
  assert.deepEqual(open.sort(), [...ANEW, ...PUBLIC].sort(), 'say in try/strip.ts whether the table goes');
  for (const table of Object.keys(GOES)) assert.ok(table in inventory.tables, table);
  // They hold no key in a column of such a name. That they go was decided one by one, so it stands here a second time.
  for (const table of [
    'alarms',
    'desk_jobs',
    'desk_projects',
    'extensions',
    'import_parts',
    'online_reads',
    'host_state',
    'house_presence',
    'house_whereabouts',
    'house_waiting',
    'vault_keys',
    'vault_asks',
  ])
    assert.ok(table in GOES, table);
});

test('try.copy: a try-out has what the owner has said, and nothing by which it could reach anybody', async (t) => {
  const d = await wholeDaemon(t, [says('By night train then.')]);
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO push_tokens (device_id, kind, token, environment, topic, push_key, created_at)
       VALUES (?, 'alert', ?, 'production', 'org.example.app', 'push-key-of-the-phone', 1)`,
    ).run([d.phone.id, TOKEN]);
    tx.prepare(
      `INSERT INTO alarms (firing_id, command, device_id, state, at, rev, due_at, is_wanted, sent, tries, created_at)
       VALUES ('one', 1, ?, 'set', 1, 'rev', ?, 1, 1, 0, 1)`,
    ).run([d.phone.id, NOW + TRY_MS]);
  });
  assert.equal(d.rows('SELECT 1 FROM alarms').length, 1);
  const work = new WorkRows(() => d.store);
  const projectId = 'dpr_' + '1'.repeat(26);
  const jobId = 'djb_' + '2'.repeat(26);
  const common = {
    threadId: thread,
    runId: 'run_' + '3'.repeat(26),
    bot: 'primary',
    space: 'personal',
    labels: NONE,
    createdAt: NOW,
  };
  work.open({ ...common, id: projectId, name: 'clock', repository: null, hosts: [] });
  work.add({
    ...common,
    id: jobId,
    projectId,
    kind: 'command',
    command: 'date',
    attempt: 1,
    canRetry: true,
    untilAt: NOW + TRY_MS,
    way: null,
  });
  const folder = await copied(t, d);
  const data = folder.data(ID);

  assert.deepEqual(folder.note(), {
    ...{ v: 1, id: ID, at: NOW, endsAt: NOW + TRY_MS, version: '1.0.0', by: '1.0.0' },
    ...{ epoch: d.store.head().epoch, forgotten: 0, model: false, spentMicro: 0, heldMicro: 0 },
  });
  assert.deepEqual(readdirSync(data).sort(), ['blobs', 'home', 'xinu.db']);
  assert.ok(existsSync(join(data, 'home', 'bots')));
  const db = new DatabaseSync(dataDir(data).database, { readOnly: true });
  const all = (sql: string): Record<string, unknown>[] => db.prepare(sql).all();
  assert.equal(all('SELECT id FROM threads').length, d.rows('SELECT id FROM threads').length);
  for (const table of Object.keys(GOES)) assert.deepEqual(all(`SELECT 1 FROM ${table} LIMIT 1`), [], table);
  assert.deepEqual(all('SELECT 1 FROM alarms'), []);
  assert.deepEqual(all('SELECT 1 FROM desk_jobs'), []);
  assert.deepEqual(all('SELECT 1 FROM desk_projects'), []);
  assert.equal(work.read(jobId)?.canRetry, true);
  assert.equal(work.project(projectId)?.name, 'clock');
  const guards = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name";
  assert.deepEqual(all(guards), d.rows(guards));
  // By these it knows what the owner has signed. How each came in is not there.
  const keys = 'SELECT key_id, pub, state FROM approval_keys ORDER BY key_id';
  assert.ok(d.rows(keys).length > 0);
  assert.deepEqual(all(keys), d.rows(keys));
  assert.deepEqual(all('SELECT 1 FROM approval_keys WHERE owner IS NOT NULL OR offer IS NOT NULL'), []);
  // The one of a model holds no key. It says which one a bot uses, and the real daemon asks it.
  assert.deepEqual(all("SELECT id FROM accounts WHERE state = 'ok' AND kind <> 'provider'"), []);
  const [real] = d.rows('SELECT sign_pub FROM devices WHERE id = ?', d.phone.id);
  assert.notEqual(all('SELECT sign_pub FROM devices')[0]?.['sign_pub'], real?.['sign_pub']);
  db.close();
  const own = newKey();
  speaksAs(dataDir(data).database, own.publicKey);
  const after = new DatabaseSync(dataDir(data).database, { readOnly: true });
  assert.deepEqual(
    after
      .prepare('SELECT DISTINCT sign_pub FROM devices')
      .all()
      .map((r) => r['sign_pub']),
    [own.publicKey],
  );
  after.close();
  // Not in a page that is free now either.
  const bytes = filesIn(data);
  assert.ok(bytes.some((b) => b.includes('Lisbon')));
  for (const word of [TOKEN, 'push-key-of-the-phone', String(real?.['sign_pub'])])
    assert.ok(!bytes.some((b) => b.includes(word)), word.slice(0, 12));

  assert.equal(folder.isEmpty(), false);
  await folder.remove();
  assert.deepEqual([folder.note(), readdirSync(join(d.root, 'try'))], [null, []]);
  await folder.remove();
});

test('try.copy: one that came to nothing counts as none', async (t) => {
  const d = await wholeDaemon(t, []);
  await hasBots(d);
  await assert.rejects(
    copied(t, d, { history: () => Promise.reject(new Error('no history')) }),
    /no history/,
  );
  assert.equal(new TryFolder(d.root).note(), null);
});

test('try.copy: what the real bots are doing is not done a second time, and a pause of theirs is not one of the copy', async (t) => {
  const d = await wholeDaemon(t, [says('By night train then.')]);
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  await d.phone.change('PUT', '/owner-place', {
    authority: d.phone.own({ kind: 'owner_place' }) as unknown as JsonObject,
  });
  d.store.tx((tx) => {
    tx.prepare("UPDATE runs SET state = 'needs_owner', ended_at = NULL WHERE thread_id = ?").run([thread]);
    // It works for long, and in its second stretch it keeps money back.
    tx.prepare(
      `INSERT INTO run_legs (run_id, leg, started_at, reserved_from, created_at)
       SELECT id, 2, 1, 1, 1 FROM runs WHERE thread_id = ?`,
    ).run([thread]);
    for (const [key, value] of Object.entries({
      paused: '1',
      'paused_by.owner': d.phone.id,
      'paused_by.restart': 'restart',
      expected_back_at: '5',
    }))
      putMeta(tx, key, value, 1);
  });
  const folder = await copied(t, d);
  const db = new DatabaseSync(dataDir(folder.data(ID)).database, { readOnly: true });
  const runs = db.prepare(
    'SELECT state, state_reason, ended_at IS NULL AS goes_on FROM runs WHERE thread_id = ?',
  );
  assert.deepEqual({ ...runs.get(thread) }, { state: 'cancelled', state_reason: 'try_out', goes_on: 0 });
  const kept = db.prepare('SELECT reserved_from FROM run_legs WHERE leg = 2').all();
  assert.deepEqual(
    kept.map((row) => row['reserved_from']),
    [null],
  );
  const meta = db.prepare(
    "SELECT key, value FROM meta WHERE key IN ('expected_back_at', 'owner_place') OR key GLOB 'paused*'",
  );
  assert.deepEqual(
    meta.all().map((row) => ({ ...row })),
    [{ key: 'paused', value: '0' }],
  );
  db.close();
});

test('try.copy: a file that the owner has changed by hand stands in the copy as they wrote it', async (t) => {
  const d = await wholeDaemon(t, []);
  await hasBots(d);
  const path = join('home', 'bots', 'primary', 'SOUL.md');
  const text = `${readFileSync(join(d.root, path), 'utf8')}\nSpeak of herons.\n`;
  writeFileSync(join(d.root, path), text);
  const folder = await copied(t, d);
  assert.equal(readFileSync(join(folder.data(ID), path), 'utf8'), text);
});

test('try.copy: a file that is swept away meanwhile makes the copy begin again, and one that is lost does not', async (t) => {
  const d = await wholeDaemon(t, []);
  await hasBots(d);
  const bytes = Buffer.from('a picture of Lisbon');
  const sha = sha256Hex(bytes);
  await d.phone.call('POST', '/blobs', bytes);
  const { blobs } = dataDir(d.root);
  await until('its place', () => existsSync(join(blobs, sha)));
  renameSync(join(blobs, sha), join(blobs, 'away'));

  let began = 0;
  /** Whether something refers to the file at the moment of the snapshot. */
  let isNamed = true;
  const store: CopyParts['store'] = {
    async snapshotInto(path, goOn) {
      began += 1;
      await d.store.snapshotInto(path, goOn);
      const db = new DatabaseSync(path);
      const { changes } = db.prepare('UPDATE blobs SET refs = ? WHERE sha256 = ?').run(isNamed ? 1 : 0, sha);
      db.close();
      assert.equal(changes, 1);
    },
  };
  const missing: CopyParts['missing'] = (sha256) => {
    assert.equal(sha256, sha);
    // The next snapshot does not name it any more.
    isNamed = false;
    return Promise.resolve('swept');
  };
  const folder = await copied(t, d, { store, missing });
  assert.equal(began, 2);
  assert.notEqual(folder.note(), null);
  isNamed = true;
  await copied(t, d, { store });
  assert.equal(began, 3);
  assert.equal(existsSync(join(dataDir(folder.data(ID)).blobs, sha)), false);
});

test('try.copy: at each step it is looked whether somebody still wants it, and whether there is room', async (t) => {
  const d = await wholeDaemon(t, []);
  await hasBots(d);
  let steps = 0;
  await copied(t, d, { room: () => Promise.resolve(void (steps += 1)) });
  assert.ok(steps >= 3, String(steps));
  for (let last = 1; last <= steps; last += 1) {
    let n = 0;
    const room = (): Promise<void> => ((n += 1) === last ? Promise.reject(noRoom()) : Promise.resolve());
    // As the real daemon does before it makes the next one.
    await new TryFolder(d.root).remove();
    await assert.rejects(copied(t, d, { room }), { details: { reason: 'no_room' } });
    let left = last;
    const ends = (): Promise<void> => Promise.resolve(void (left -= 1));
    await assert.rejects(copied(t, d, { room: ends, goesOn: () => left > 0 }), {
      details: { reason: 'ended' },
    });
    assert.equal(new TryFolder(d.root).note(), null);
  }
});
