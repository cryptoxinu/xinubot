import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { PATHS } from '../../src/backup/set.ts';
import { asidesIn } from '../../src/update/aside.ts';
import { COPIED, HELD, copyFolder, copyOwn, sizeOf } from '../../src/update/folders.ts';
import { onEnd } from '../support/on-end.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const inventory = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/schema/store.json'), 'utf8'),
) as { paths: Record<string, unknown> };

/** The part of "Save this" that a way back has to know of: the value of this message has gone into the vault. */
const gaveToVault = (message: string, at: number): string =>
  `PRAGMA foreign_keys = OFF;
   INSERT INTO vault_takes (source, item_id, version, how, said, created_at)
   VALUES ('${message}', 'itm_00000000000000000000000000', 1, 'new', 'x', ${at});`;

/** A mail that the owner let go during the trial. */
const sentMail = (at: number): string =>
  `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, binding, target, target_key, machine,
     payload_blob, digest, labels, facts, policy_version, decision, epoch, state, dispatched_at, expires_at, created_at)
   VALUES ('act_00000000000000000000000000', 'run', 'stp', 'primary', 'personal', 'mail', 'send', 1,
     '{"channel":"mail","to":["kim@holt.example"]}', 'k', 'host', 'x', 'x', '{}', '{}', 1, '{}', 1, 'confirmed',
     ${at}, ${at}, ${at});`;

/** Every file below a folder, by its path in it. */
const below = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((name) => statSync(join(folder, name)).isFile())
        .sort()
    : [];

test('R-542: every path of the data folder is in the copy from before an update, or left out on purpose', (t) => {
  const why = 'say in update/folders.ts whether the copy of an update holds these paths';
  const missing = (names: readonly string[]): string[] => names.filter((p) => !(p in COPIED));
  assert.deepEqual(missing(Object.keys(inventory.paths)), [], why);
  assert.deepEqual(missing(Object.keys(PATHS)), [], why);
  // What a start really makes, whatever the inventory says of it.
  const known = new Set(Object.keys(COPIED).map((p) => p.split('/')[0]));
  const there = readdirSync(tempStore(t).dir.root).filter((n) => !/^xinu\.db-/.test(n));
  assert.deepEqual(
    there.filter((n) => !known.has(n)),
    [],
    why,
  );
  // Nothing is named here that is not a path any more.
  assert.deepEqual(
    Object.keys(COPIED).filter((p) => !(p in PATHS)),
    [],
  );
  for (const [path, use] of Object.entries(COPIED))
    if (typeof use === 'object' && 'out' in use) assert.ok(use.out.length > 10, path);
});

test('R-542: a folder is copied with all that is in it, but for keys, links and what is only half written', async (t) => {
  const [from, to] = [join(tempRoot(t), 'from'), join(tempRoot(t), 'to')];
  mkdirSync(join(from, 'deep', 'er'), { recursive: true, mode: 0o700 });
  mkdirSync(join(to, '..'), { recursive: true });
  writeFileSync(join(from, 'a.json'), 'a', { mode: 0o600 });
  writeFileSync(join(from, 'a.json.new'), 'hal', { mode: 0o600 });
  writeFileSync(join(from, 'deep', 'er', 'b'), 'b', { mode: 0o600 });
  writeFileSync(join(from, 'keys.json'), 'secret', { mode: 0o600 });
  symlinkSync('/etc/hosts', join(from, 'hosts'));
  await copyFolder(from, to, /^keys\.json$/);
  assert.deepEqual(below(to), ['a.json', 'deep/er/b']);
  assert.equal(readFileSync(join(to, 'deep', 'er', 'b'), 'utf8'), 'b');
  assert.equal(statSync(join(to, 'deep')).mode & 0o777, 0o700);
  assert.equal(statSync(join(to, 'a.json')).mode & 0o777, 0o600);
  // One that is not there is an empty one: that is how it was.
  await copyFolder(join(from, 'nowhere'), join(to, 'empty'));
  assert.deepEqual(readdirSync(join(to, 'empty')), []);
});

test('R-542: a folder that nobody may open counts as nothing, and all beside it is counted', (t) => {
  const folder = tempRoot(t);
  mkdirSync(join(folder, 'closed'), { recursive: true });
  writeFileSync(join(folder, 'closed', 'a'), 'nobody sees it');
  writeFileSync(join(folder, 'b'), 'three');
  chmodSync(join(folder, 'closed'), 0o000);
  onEnd(t, () => {
    chmodSync(join(folder, 'closed'), 0o700);
  });
  assert.equal(sizeOf(folder), 5);
});

test('R-542: a link that took the place of a file after the list was read is not followed', async (t) => {
  // On a Mac the folder for temporary files lies behind a link itself.
  const made = tempRoot(t);
  mkdirSync(made);
  const root = realpathSync(made);
  writeFileSync(join(root, 'private'), 'of the owner', { mode: 0o600 });
  symlinkSync(join(root, 'private'), join(root, 'matter.json'));
  assert.equal(await copyOwn(join(root, 'matter.json'), join(root, 'copy')), false);
  assert.equal(await copyOwn(root, join(root, 'copy')), false, 'nor is a folder a file');
  assert.equal(existsSync(join(root, 'copy')), false);
  assert.equal(await copyOwn(join(root, 'private'), join(root, 'copy')), true);
  assert.equal(readFileSync(join(root, 'copy'), 'utf8'), 'of the owner');
});

test('R-542: a way back brings the folders of before too, puts the newer ones aside, and no key is ever copied', async (t) => {
  assert.ok(Object.keys(HELD).includes('house'));
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  const house = join(mac.root, 'house');
  const write = (name: string, text: string): void => writeFileSync(join(house, name), text, { mode: 0o600 });
  const read = (name: string): string => readFileSync(join(house, name), 'utf8');
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  await mac.up();
  await mac.pair();
  const said = await mac.write('the word quince');
  write('things.json', '{"as":"before"}');
  write('simulated-secrets.json', '{"house.fabric":"canary-of-a-key"}');
  const { entry } = shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  const inTrial = await mac.rests('trial');
  assert.deepEqual(inTrial.previous?.added, { messages: 0, files: 0, vault: 0, house: 0, devices: 0 });
  await mac.write('the word marzipan');
  assert.ok(((await mac.status()).previous?.added?.messages ?? 0) >= 1);
  write('things.json', '{"as":"after"}');
  write('new.json', '{"of":"the newer build"}');
  const holds = (word: string): string[] =>
    below(join(mac.root, 'previous')).filter((f) =>
      readFileSync(join(mac.root, 'previous', f)).includes(word),
    );
  assert.deepEqual(holds('"before"'), ['snapshot/folders/house/things.json']);
  assert.deepEqual(holds('canary-of-a-key'), []);

  mac.daemon.child.kill('SIGKILL');
  await mac.daemon.ended;
  // What an earlier message says went into the vault during the trial: it is no longer there in clear.
  const db = new DatabaseSync(join(mac.root, 'xinu.db'));
  db.exec(gaveToVault(said, Date.now()));
  db.exec(sentMail(Date.now()));
  db.close();
  await mac.returns();
  // It cannot read what is there, and counts it all the same.
  const { previous } = await mac.status();
  const came = previous?.added?.messages ?? 0;
  assert.ok(came >= 1);
  await mac.goBack(previous as { version: string; dataFrom: number });
  await mac.daemon.ended;
  await mac.up();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  await mac.rests('went_back');
  await mac.settledBack();
  assert.equal(read('things.json'), '{"as":"before"}');
  assert.equal(existsSync(join(house, 'new.json')), false);
  // The key was never a part of it: it is where it was, and nowhere else.
  assert.equal(read('simulated-secrets.json'), '{"house.fabric":"canary-of-a-key"}');
  assert.deepEqual(holds('canary-of-a-key'), []);

  const [aside, ...more] = asidesIn(mac.root);
  assert.deepEqual(more, []);
  assert.deepEqual([aside?.from, aside?.dataFrom], ['2.0.0', previous?.dataFrom]);
  const lies = below(join(mac.root, 'previous', 'aside', String(aside?.id)));
  for (const name of ['xinu.db', 'home/.git/HEAD', 'house/things.json', 'house/new.json'])
    assert.ok(lies.includes(name), name);
  // The value is taken out of the older message once more. That is no word of the owner, so nobody warns of the rest.
  await mac.purged();
  // The owner hears of it, sees how much it is, and alone says when it goes.
  const page = await mac.status();
  const [seen] = page.aside ?? [];
  assert.deepEqual(
    [seen?.id, seen?.from, seen?.added.messages, seen?.holdsPurged],
    [aside?.id, '2.0.0', came, undefined],
  );
  assert.ok((seen?.size ?? 0) > 10_000);
  const notice = await mac.told('update_aside');
  assert.match(notice, /is not lost/);
  // The older data cannot know of it, so the owner hears that it went, and nothing of whom or what.
  assert.match(notice, /After the update 1 mail went out, on \d+ \w+\. That is not shown here any more/);
  assert.doesNotMatch(notice, /holt/);
  await mac.phone.change('POST', '/resume', { authority: mac.phone.own({ kind: 'resume' }) as never });
  await mac.purge(await mac.write('the word nougat'));
  assert.equal((await mac.status()).aside?.[0]?.holdsPurged, true);
  assert.match(await mac.told('update_holds_aside'), /Nothing deletes that but you/);
  await assert.rejects(mac.phone.change('DELETE', '/update/aside/1'), { code: 'not_found' });
  assert.deepEqual(mac.left(), ['previous/aside']);
  await mac.phone.change('DELETE', `/update/aside/${String(aside?.id)}`);
  assert.equal((await mac.status()).aside, undefined);
  await mac.down();
  assert.deepEqual(mac.left(), []);
  assert.deepEqual(mac.rows("SELECT id FROM messages WHERE blocks LIKE '%quince%'"), []);
  assert.deepEqual(mac.rows("SELECT value FROM meta WHERE key = 'update_again'"), []);
});
