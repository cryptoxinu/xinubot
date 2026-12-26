import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ReleaseEntry } from '@xinu/proto';
import { inLanes } from '../support/fault-harness.ts';
import { GONE } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';
import { REPOSITORY, Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';

const LANES = 2;
const PLANTED = "SELECT count(*) FROM sqlite_schema WHERE name = 'planted'";

const stopped = async (m: UpdateMac, entry: ReleaseEntry, point: string): Promise<void> => {
  await m.up({ XINU_FAULT: `${point}:1` });
  await m.sign(entry);
  assert.equal((await m.over()).signal, 'SIGKILL', point);
};
/** The second build falls for good before it can start again, so nobody has given the update to the third one up. */
const oldestAgain = async (m: UpdateMac): Promise<void> => {
  const { placed, previous } = m;
  assert.ok(previous !== null);
  Object.assign(m, { newer: placed, placed: previous, previous: null });
  m.seen = {
    ...{ state: 'returned', from: '1.0.0', to: '2.0.0', reason: 'not_good', again: '2.0.0' },
    ...{ updater: true, repository: REPOSITORY },
  };
  await m.up();
  const { state } = await m.status();
  assert.deepEqual([state?.state, state?.version], ['waits_for_owner', '2.0.0']);
};
/** How the second update comes to nothing. In the end a build runs that offers the way back. */
const ENDS: Record<string, (m: UpdateMac, entry: ReleaseEntry) => Promise<void>> = {
  async 'its copy cannot be made'(m, entry) {
    const house = join(m.root, 'house');
    const locked = join(house, 'locked.json');
    mkdirSync(house, { recursive: true });
    writeFileSync(locked, '{}', { mode: 0 });
    await m.up();
    await m.sign(entry);
    assert.equal((await m.rests('refused')).state?.reason, 'snapshot_failed');
    await m.settled();
    chmodSync(locked, 0o600);
  },
  async 'Xinu Host refuses it'(m, entry) {
    m.refuses = { install: 'not_placed' };
    await m.up();
    await m.sign(entry);
    await m.rests('refused');
    await m.settled();
  },
  async 'a stop once its copy is made'(m, entry) {
    await stopped(m, entry, 'after_update_copied');
    await m.up();
    await m.rests('refused');
    await m.settled();
  },
  async 'a stop before Xinu Host is asked'(m, entry) {
    await stopped(m, entry, 'before_update_asked');
    await m.up();
    await m.rests('refused');
    await m.settled();
  },
  async 'the build itself falls once its copy is made'(m, entry) {
    await stopped(m, entry, 'after_update_copied');
    await oldestAgain(m);
  },
  async 'the build itself falls before Xinu Host is asked'(m, entry) {
    await stopped(m, entry, 'before_update_asked');
    await oldestAgain(m);
  },
};

/** Version 2, which has changed the database, is good and is offered version 3. The way back to version 1 lies ready. */
async function offeredAThird(
  t: TestContext,
): Promise<{ mac: UpdateMac; entry: ReleaseEntry; dataFrom: number }> {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  const newer = await newerSchema(t, '2.0.0', { updates: true });
  mac.builds.set('2.0.0', newer);
  await mac.up();
  await mac.pair();
  const first = shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(first.entry);
  await mac.hostGoesOn();
  const dataFrom = (await mac.rests('good')).previous?.dataFrom;
  assert.ok(dataFrom !== undefined);
  await mac.settled();
  await mac.down();
  // It would look again only after ten minutes.
  mac.change("DELETE FROM meta WHERE key = 'update_checked_at'");
  await mac.up();
  const { entry } = shelf.put('3.0.0');
  await mac.offered('3.0.0');
  return { mac, entry, dataFrom };
}

test('R-542: a second update that comes to nothing leaves the way back of the first one, with its data', async (t) => {
  const { mac, entry, dataFrom } = await offeredAThird(t);
  await mac.down();
  const folder = join(dirname(tempRoot(t)), 'cases');
  await inLanes(LANES, Object.entries(ENDS), async ([name, end]) => {
    const to = join(folder, name.replaceAll(' ', '-'));
    mkdirSync(to, { recursive: true });
    const m = mac.copy(to);
    try {
      await end(m, entry);
      for (const time of ['at once', 'after a restart']) {
        const { previous } = await m.status();
        assert.deepEqual([previous?.version, previous?.dataFrom], ['1.0.0', dataFrom], time);
        await m.down();
        if (time === 'at once') assert.equal(m.left().includes('previous/snapshot-before'), false);
        await m.up();
      }
      await m.goBack({ version: '1.0.0', dataFrom });
      await m.hostGoesOn();
      m.phone.epoch = Number((await m.daemon.helper.call('daemon.status', {})).epoch);
      assert.equal((await m.rests('went_back')).current.version, '1.0.0');
      await m.settledBack();
      await m.down();
      assert.deepEqual([m.rows(PLANTED), m.left()], [['0'], ['previous/aside']]);
    } catch (e) {
      throw new Error(name, { cause: e });
    } finally {
      m.daemon.child.kill('SIGKILL');
      await m.daemon.ended;
      rmSync(to, GONE);
    }
  });
});

test('R-542: a build whose successor ran and fell waits with its own copy, not with the older one that lies there too', async (t) => {
  const { mac, entry, dataFrom } = await offeredAThird(t);
  mac.builds.set('3.0.0', await newerSchema(t, '3.0.0', { sick: true, tables: 2 }));
  await mac.sign(entry);
  await mac.hostGoesOn();
  const { current, state, previous } = await mac.status();
  assert.deepEqual(
    [current.version, state?.state, state?.version, previous?.version],
    ['2.0.0', 'waits_for_owner', '3.0.0', '2.0.0'],
  );
  assert.ok(previous?.dataFrom !== undefined && previous.dataFrom > dataFrom);
  await mac.goBack({ version: '2.0.0', dataFrom: previous.dataFrom });
  await mac.hostGoesOn();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  assert.equal((await mac.rests('went_back')).current.version, '2.0.0');
  await mac.settledBack();
  await mac.down();
  assert.deepEqual([mac.rows(PLANTED), mac.left()], [['1'], ['previous/aside']]);
});
