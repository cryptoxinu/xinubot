import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { snapshotOf } from '../../src/restore/fetch.ts';
import { tempRoot } from '../support/temp-store.ts';
import { makeInstallation, tryOut } from './installation.ts';
import { openKilled, startsAsRelease } from './killed.ts';
import { openRestored } from './restored.ts';
import { triesParts, triesTables } from './tries.ts';
import { comesBack, leaves, returns, uses, writesDown } from './way-back.ts';

/**
 * The rest of rule 11 of L95. `prove` does it for every kept release, and here the build of today does it with its own
 * installation, so that what is wrong with the proof itself is seen before there is a release.
 */
test('kept: the backup, a kill in the middle and the way back', async (t) => {
  const version = '0.0.1';
  const packed = await makeInstallation(t, version);

  await t.test('kept.restored: (f) on a new Mac, from the backup of the release', async (one) => {
    const opened = await openRestored(one, packed);
    assert.deepEqual(await triesParts(opened, { way: 'set' }), []);
  });
  await t.test('kept.planted (f): a row that no backup has brought', async (one) => {
    const opened = await openRestored(one, packed, "DELETE FROM shipped_parts WHERE bot = 'travel'");
    const faults = await triesParts(opened, { way: 'set', only: ['bots'] });
    assert.deepEqual(
      faults.map((f) => f.part),
      ['bots'],
      'nobody has noticed it',
    );
  });

  await t.test('kept.killed: (g) the power goes again and again while it is upgraded', async (one) => {
    const opened = await openKilled(one, packed);
    assert.deepEqual([...(await triesParts(opened)), ...(await triesTables(one, opened))], []);
  });

  await t.test('kept.planted (g): a migration that was done by half', async (one) => {
    const half = 'CREATE TABLE test_moved (seq INTEGER NOT NULL, type TEXT NOT NULL)';
    await assert.rejects(openKilled(one, packed, half), /migration_run was not reached/);
  });

  await t.test('kept.release: the program of a release starts on it', async (one) => {
    assert.deepEqual(await startsAsRelease(one, packed), []);
  });

  await t.test(
    'kept.try_out: another phone connects at the hour it is now, and finds the bots',
    async (one) => {
      const { w, code } = await tryOut(one, packed);
      const { d } = w;
      assert.ok(Math.abs(d.host.clock.now() - Date.now()) < 60_000, 'its clock is of another day');
      const phone = await d.device('phone').pair(await code());
      await phone.snapshot();
      const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
      const { runId } = await phone.send((thread as { id: string }).id, 'Good morning.');
      assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
      assert.notEqual(await code(), await code(), 'a code counts once');
    },
  );

  await t.test('kept.back: (h) the owner goes back, and the older build finds its data', async (one) => {
    const folder = join(dirname(tempRoot(one)), 'way');
    await one.test('it lets go', (act) => leaves(act, { packed, version, folder }));
    const then = `${folder}-then`;
    cpSync(folder, then, { recursive: true });
    await one.test('the new one is used', async (act) => assert.deepEqual(await uses(act, folder), []));
    const broken = `${folder}-broken`;
    cpSync(folder, broken, { recursive: true });
    await one.test(
      'kept.planted (h): a row, a file, a file of the home and a picture that the copy has missed',
      async () => {
        const { file, plan, blob } = missed(then, version, broken);
        const lost = [`blobs/${blob}`, `home/${file}`, `house/${plan}`, 'xinu.db/shipped_parts'];
        assert.deepEqual(await comesBack(broken), lost);
      },
    );
    await one.test('it is back', async (act) => {
      const { differs, ...opened } = await returns(act, folder);
      assert.deepEqual(differs, []);
      assert.deepEqual(await triesParts(opened, { way: 'back' }), []);
    });
  });
});

/**
 * Makes `broken` a way back to `then`, the data that the older build has left, whose copy lacks a row, and never took a
 * file of a bot, a file of the home and a picture.
 */
function missed(then: string, version: string, broken: string): Record<'file' | 'plan' | 'blob', string> {
  const [file, plan, picture] = ['bots/travel/NOTES.md', 'plan.json', 'a picture'];
  const blob = sha256Hex(Buffer.from(picture));
  const data = join(then, 'data');
  const home = join(data, 'home', file);
  mkdirSync(dirname(home), { recursive: true });
  writeFileSync(home, 'What the bot knows of the trip.\n');
  mkdirSync(join(data, 'house'), { recursive: true });
  writeFileSync(join(data, 'house', plan), '{"floors":1}');
  writeFileSync(join(data, 'blobs', blob), picture);
  const live = new DatabaseSync(join(data, 'xinu.db'));
  const columns = ['sha256', 'size', 'media_type', 'origin', 'labels', 'refs', 'created_at'];
  live
    .prepare(`INSERT INTO blobs (${columns.join()}) VALUES (?, ?, 'image/png', 'owner', '{}', 1, 0)`)
    .run(blob, picture.length);
  live.close();
  writesDown(then, version);
  cpSync(join(then, 'was.json'), join(broken, 'was.json'));
  const copy = new DatabaseSync(snapshotOf(join(broken, 'data')).database);
  copy.exec("DELETE FROM shipped_parts WHERE bot = 'travel'");
  copy.close();
  return { file, plan, blob };
}
