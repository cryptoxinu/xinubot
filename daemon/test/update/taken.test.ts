import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { putAgain } from '../../src/update/state.ts';
import { UpdateFiles } from '../../src/update/journal.ts';
import { ALL, joined, takenAway } from '../../src/update/taken.ts';
import { pair, view, withHouse } from '../house/support/with-daemon.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';

const LINK = (id: string, kind: string): string =>
  `INSERT INTO house_links (id, driver, kind, name, reach, reach_since, added_at, created_at)
   VALUES ('${id}', 'matter', '${kind}', 'x', 'ok', 1, 1, 1);`;
const DEVICE = (id: string, link: string): string =>
  `INSERT INTO house_devices (id, link_id, driver, kind, reach, reach_since, added_at, created_at)
   VALUES ('${id}', '${link}', 'matter', 'light', 'ok', 1, 1, 1);`;
const HOUSE = `INSERT INTO house (id, name, marks, created_at) VALUES (1, 'Home', '[]', 1);`;

test('R-542: what was taken away since the copy is found by its id, and what nobody can read is said', async (t) => {
  const { store } = tempStore(t);
  const folder = dirname(tempRoot(t));
  const at = (name: string): string => join(folder, name);
  await store.snapshotInto(at('empty.db'));
  const made = (name: string, sql: string): string => {
    copyFileSync(at('empty.db'), at(name));
    const db = new DatabaseSync(at(name));
    db.exec(sql);
    db.close();
    return at(name);
  };
  const before =
    HOUSE +
    LINK('hl_f', 'fabric') +
    LINK('hl_b', 'bridge') +
    DEVICE('dev_1', 'hl_f') +
    DEVICE('dev_2', 'hl_f');
  const older = openDatabase(made('older.db', before + DEVICE('dev_3', 'hl_b')), { waitMs: 0 });
  t.after(() => older.close());
  const read = (sql: string): ReturnType<typeof takenAway> => {
    const newer = openDatabase(made(`newer-${sql.length}.db`, sql), { waitMs: 0 });
    try {
      return takenAway(newer, older, 5);
    } finally {
      newer.close();
    }
  };
  // The third one is gone behind its bridge, which is the word of the bridge and not of the owner.
  assert.deepEqual(read(before), { taken: {}, unread: [] });
  const one = HOUSE + LINK('hl_f', 'fabric') + LINK('hl_b', 'bridge') + DEVICE('dev_2', 'hl_f');
  assert.deepEqual(read(one).taken, { house: ['dev_1'] });
  assert.deepEqual(
    read(HOUSE + LINK('hl_f', 'fabric') + DEVICE('dev_1', 'hl_f') + DEVICE('dev_2', 'hl_f')).taken,
    {
      house: ['hl_b'],
    },
  );
  assert.deepEqual(read('').taken, { house: [ALL] });
  // A newer build keeps them in another way. Nobody guesses, and the owner is told.
  assert.deepEqual(read(`${before} DROP TABLE vault_takes;`), { taken: {}, unread: ['vault'] });
  const none = store.readTx((r) => takenAway(r, null, 5));
  assert.deepEqual(none, {
    taken: {},
    unread: ['house', 'vault'],
  });
});

test('R-542: what two ways back have to take away is one list, and the whole house has everything in it', () => {
  assert.deepEqual(joined({ house: ['a', 'b'] }, { house: ['b', 'c'], vault: ['m'] }), {
    ...{ house: ['a', 'b', 'c'], vault: ['m'] },
  });
  assert.deepEqual(joined({ house: ['a'] }, { house: [ALL] }), { house: [ALL] });
  assert.deepEqual(joined({ house: [ALL] }, {}), { house: [ALL] });
  assert.deepEqual(joined({}, {}), {});
});

test('R-542: a device that was removed after the copy is removed again from the house of before, once that is in reach', async (t) => {
  const { d, home, leaves } = await withHouse(t);
  const [one, two] = [await home.lamp('Desk lamp'), await home.lamp('Hall lamp')];
  await pair(d, one.code);
  await pair(d, two.code);
  const device = d.rows(
    "SELECT d.id FROM house_devices d JOIN house_parts p ON p.device_id = d.id WHERE p.name = 'Desk lamp'",
  )[0]?.['id'] as string;
  // As after a way back: the rows and the files know it, and it was taken away in the data that went aside.
  leaves();
  await until('it is not at home', () => d.host.port('house').keeper.place !== 'here');
  const again = (): unknown => d.rows("SELECT value FROM meta WHERE key = 'update_again'")[0]?.['value'];
  d.store.tx((tx) => putAgain(tx, { house: [device, 'dev_00000000000000000000000000'] }, 1));
  const updates = d.host.port('updates');
  updates.takeAgain();
  await until('it was tried', () => d.lines.some((l) => l.includes('update.again')));
  assert.ok(again() !== undefined, 'what cannot go yet is not forgotten');
  assert.equal(one.controllers, 1);
  // Another way back in the meantime, to a build that can read the data as it is, has nothing more to take away.
  new UpdateFiles(d.root).writeBack({
    ...{ v: 1, step: 'agreed', startedAt: 1, from: '1.1.0', to: '1.0.0', swaps: true, minEpoch: 1 },
  });
  await updates.settle();
  assert.match(String(again()), new RegExp(device), 'what is still to be done outlives it');

  mkdirSync(join(d.root, 'house'), { recursive: true });
  writeFileSync(join(d.root, 'house', 'simulated.json'), JSON.stringify({ hub: home.hub.port }));
  await until('it is at home', () => d.host.port('house').keeper.place === 'here');
  updates.tidy();
  await until('it is done', () => again() === undefined);
  assert.deepEqual([one.controllers, two.controllers], [0, 1]);
  assert.deepEqual(
    (await view(d)).parts.map((p) => p.name),
    ['Hall lamp'],
  );
  assert.equal(readFileSync(join(d.root, 'house', 'things.json'), 'utf8').includes(device), false);
});
