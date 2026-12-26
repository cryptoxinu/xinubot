import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { tempRoot } from '../support/temp-store.ts';
import { makeInstallation, tryOut } from './installation.ts';
import { openKilled, startsAsRelease } from './killed.ts';
import { openRestored } from './restored.ts';
import { triesParts, triesTables } from './tries.ts';
import { leaves, returns, uses } from './way-back.ts';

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

  await t.test('kept.killed: (g) the power goes again and again while it is upgraded', async (one) => {
    const opened = await openKilled(one, packed);
    assert.deepEqual([...(await triesParts(opened)), ...(await triesTables(one, opened))], []);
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
    await one.test('the new one is used', async (act) => assert.deepEqual(await uses(act, folder), []));
    await one.test('it is back', async (act) => {
      const { differs, ...opened } = await returns(act, folder);
      assert.deepEqual(differs, []);
      assert.deepEqual(await triesParts(opened, { way: 'back' }), []);
    });
  });
});
