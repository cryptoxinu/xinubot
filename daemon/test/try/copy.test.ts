import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { newKey } from '@xinu/proto/keys';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { copyForTry, speaksAs } from '../../src/try/copy.ts';
import { TRY_MS, TryFolder } from '../../src/try/folder.ts';
import { GOES } from '../../src/try/strip.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const TOKEN = 'c0ffee'.repeat(10);
const NOW = 1_800_000_000_000;

const inventory = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/schema/store.json'), 'utf8'),
) as { tables: Record<string, { columns: Record<string, unknown> }> };

async function copied(t: TestContext, d: WholeDaemon): Promise<TryFolder> {
  const { host, store, root } = d;
  const worker = new WorkerLink();
  t.after(() => worker.end());
  await copyForTry({
    ...{ root, blobs: dataDir(root).blobs, store, worker, now: NOW, model: false },
    ...{ version: '1.0.0', by: '1.0.0' },
    history: (commit) => host.port('homeRepo').exportAt(commit),
  });
  return new TryFolder(root);
}
/** Every file below a folder, whole. */
const filesIn = (folder: string): Buffer[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path));

test('try.stripped: every column that can hold a key is in a table that goes, or is known to open nothing', () => {
  // The names of things, and signatures of the owner, which prove a rule and open nothing without their key.
  const HARMLESS =
    /^(?:key|key_id|sign_key_id|target_key|idempotency_key|title_key|next_key|trigger_key|dedupe_key|signature|with_signature|tokens|most_tokens_a_byte)$/;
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
  });
  const folder = await copied(t, d);

  assert.deepEqual(folder.note(), {
    ...{ v: 1, at: NOW, endsAt: NOW + TRY_MS, version: '1.0.0', by: '1.0.0' },
    ...{ epoch: d.store.head().epoch, model: false, spentMicro: 0 },
  });
  assert.deepEqual(readdirSync(folder.data).sort(), ['blobs', 'home', 'xinu.db']);
  assert.ok(existsSync(join(folder.data, 'home', 'bots')));
  const db = new DatabaseSync(dataDir(folder.data).database, { readOnly: true });
  const all = (sql: string): Record<string, unknown>[] => db.prepare(sql).all();
  assert.equal(all('SELECT id FROM threads').length, d.rows('SELECT id FROM threads').length);
  for (const table of Object.keys(GOES)) assert.deepEqual(all(`SELECT 1 FROM ${table} LIMIT 1`), [], table);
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
  speaksAs(dataDir(folder.data).database, own.publicKey);
  const after = new DatabaseSync(dataDir(folder.data).database, { readOnly: true });
  assert.deepEqual(
    after
      .prepare('SELECT DISTINCT sign_pub FROM devices')
      .all()
      .map((r) => r['sign_pub']),
    [own.publicKey],
  );
  after.close();
  // Not in a page that is free now either.
  const bytes = filesIn(folder.data);
  assert.ok(bytes.some((b) => b.includes('Lisbon')));
  for (const word of [TOKEN, 'push-key-of-the-phone', String(real?.['sign_pub'])])
    assert.ok(!bytes.some((b) => b.includes(word)), word.slice(0, 12));

  assert.equal(folder.remove(), true);
  assert.deepEqual([folder.note(), readdirSync(join(d.root, 'try'))], [null, []]);
  assert.equal(folder.remove(), false);
});

test('try.copy: one that came to nothing leaves nothing', async (t) => {
  const d = await wholeDaemon(t, []);
  const worker = new WorkerLink();
  t.after(() => worker.end());
  await assert.rejects(
    copyForTry({
      ...{ root: d.root, blobs: dataDir(d.root).blobs, store: d.store, worker, now: NOW },
      ...{ version: '1.0.0', by: '1.0.0' },
      history: () => Promise.reject(new Error('no history')),
      model: false,
    }),
  );
  assert.deepEqual(readdirSync(join(d.root, 'try')), []);
});
