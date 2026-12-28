import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { jobs } from '../../src/engine/registry.ts';
import { openSet } from '../support/backup-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { gitIn } from '../support/real-git.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, says } from '../support/used-daemon.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const TABLES = ['vault_items', 'vault_versions', 'vault_takes', 'vault_kept', 'vault_files', 'vault_keys'];
const vaultOf = (d: WholeDaemon): Record<string, unknown>[][] =>
  TABLES.map((table) =>
    d.rows(`SELECT * FROM ${table} ORDER BY 1, 2`).map((row) => {
      // A restore tells Xinu Host each choice again, and counts that beside the row.
      const { choice_state, choice_count, ...rest } = row;
      void [choice_state, choice_count];
      return rest;
    }),
  );
const SOUL = 'bots/primary/SOUL.md';
const names = (home: string): string =>
  gitIn(home, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/xinu');

test('restore.vault: items come back as they were sealed, one that was removed since does not, and the work of the owner in home/.git is there', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const was = await wholeDaemon(t, [says('Kept.'), says('Kept.'), says('Kept.')], {
    backup: { root: disk, key: JSON.stringify(key) },
  });
  const thread = await was.thread();
  // The first came before the owner had a key, so that only this Mac opens it.
  await was.ask(thread, 'the wifi password is Quill#Mast77x');
  const ownerPub = new PairOfKeys().pub;
  was.mac.vault.ownerPub = ownerPub;
  // The owner's key as a phone holds it: sealed for its chip, and so of no use to whoever has a set.
  was.host.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO vault_keys (recipient, key_id, approval_key, wrap, owner_pub, generation, state, created_at)
         VALUES (?, 'k', ?, 'sealed', ?, 1, 'in_force', 0)`,
      )
      .run([was.phone.id, was.phone.approve?.keyId ?? '', ownerPub]),
  );
  await was.ask(thread, 'my netflix login is sam@example.com / Trout77!x ok?');
  await was.ask(thread, 'the wifi password of the cabin is Fjord#Lamp31q');
  const items = was.rows("SELECT id, title FROM vault_items WHERE state <> 'removed' ORDER BY id");
  assert.equal(items.length, 3, JSON.stringify(items));

  const home = join(was.root, 'home');
  appendFileSync(join(home, SOUL), 'A thought of mine.\n');
  gitIn(home, 'add', '--', SOUL);
  gitIn(home, 'commit', '-qm', 'mine');
  await jobs.get('bots.outside_edits')?.fn();
  // It gets its name when the daemon next moves the branch.
  const about = await was.phone.call('GET', `/home/file?path=${encodeURIComponent(SOUL)}`);
  await was.phone.change('POST', '/bots/primary/files', {
    ...{ path: 'notes/one.md', text: 'ours\n', baseCommit: about['commit'] ?? '' },
  });
  assert.match(names(home), /^refs\/xinu\/(kept|done)\//);

  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.host.port('backupService').idle();
  const [sealed, byHand] = [vaultOf(was), names(home)];
  const { bytes } = await openSet(t, disk, key, set);
  for (const value of ['Quill#Mast77x', 'Trout77!x', 'Fjord#Lamp31q'])
    assert.ok(!bytes.includes(value), 'no set holds a value');
  // It is kept, as the next set of the same day would take its place.
  await was.mac.call('daemon.backup_keep', { set, keep: true });
  const gone = String(items[2]?.['id']);
  const { tombstoneId } = await was.phone.change('POST', `/vault/items/${gone}/forget`);
  await was.host.port('backupService').idle();
  // The next set knows of it at once, and the older one is out of date as after any purge.
  await was.phone.change('POST', '/backup/run', {});
  const now = await rested(was);
  assert.deepEqual(
    now.sets.map((s) => [s.name === set, s.stale]),
    [
      [true, true],
      [false, false],
    ],
  );
  await was.host.port('backupService').idle();
  await was.stop();

  const mac = newMac(t, { disk, key, set });
  const d = await onNewMac(t, mac, []);
  const isGone = (r: Record<string, unknown>): boolean => (r['id'] ?? r['item_id']) === gone;
  const left = (tables: Record<string, unknown>[][]) => tables.map((rows) => rows.filter((r) => !isGone(r)));
  assert.deepEqual(left(vaultOf(d)), left(sealed), 'each envelope byte for byte');
  const [row] = d.rows('SELECT state, title, hint FROM vault_items WHERE id = ?', gone);
  assert.deepEqual({ ...row }, { state: 'removed', title: '', hint: '{}' });
  assert.deepEqual(d.rows('SELECT 1 FROM vault_versions WHERE item_id = ?', gone), []);
  assert.match(JSON.stringify(d.rows('SELECT blocks FROM messages')), /\[vault: removed\]/);
  assert.equal(d.rows('SELECT id FROM tombstones')[0]?.['id'], tombstoneId);
  assert.ok(!readFileSync(join(d.root, 'xinu.db')).includes(String(sealed[1]?.at(-1)?.['envelope'])));

  const itsHome = join(d.root, 'home');
  // The bots are at work here already, and may have moved it from `kept` to `done`.
  const anyFolder = (all: string): string => all.replaceAll(/refs\/xinu\/(kept|done)\//g, '');
  assert.equal(anyFolder(names(itsHome)), anyFolder(byHand));
  const [, commit = ''] = byHand.split('\n')[0]?.split(' ') ?? [];
  assert.match(gitIn(itsHome, 'show', `${commit}:${SOUL}`), /A thought of mine\./);
  assert.equal(gitIn(itsHome, 'fsck', '--strict', '--no-dangling'), '');

  // What only the old Mac could open stays closed here, and says so once a device of the owner opens the vault again.
  d.mac.vault.ownerPub = ownerPub;
  const again = await pairAgain(d, was.phone);
  d.host.store.tx((tx) =>
    tx
      .prepare('UPDATE vault_keys SET recipient = ?, approval_key = ? WHERE recipient = ?')
      .run([again.id, again.approve?.keyId ?? '', was.phone.id]),
  );
  await d.host.port('vault').settle();
  const [told] = d.rows(
    "SELECT payload FROM events WHERE type = 'health.changed' AND json_extract(payload, '$.component') = 'vault' ORDER BY seq DESC",
  );
  assert.match(String(told?.['payload']), /1 item of the vault cannot be opened on this Mac/);
  assert.deepEqual(left(vaultOf(d))[1], left(sealed)[1]);

  // The vault and the purger of memory both know of what was removed: a ledger that is made again has it once.
  await d.stop();
  const ledger = join(d.root, 'ledger', 'revocations.jsonl');
  rmSync(ledger);
  const next = await onNewMac(t, mac, []);
  assert.equal(
    next.rows("SELECT value FROM meta WHERE key = 'ledger_rebuilt'").length,
    1,
    'it was made again',
  );
  assert.equal(readFileSync(ledger, 'utf8').split(tombstoneId as string).length - 1, 1);
});
