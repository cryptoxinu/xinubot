import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { isOn } from '../../src/features/switches.ts';
import { putAgain } from '../../src/update/state.ts';
import { UpdateFiles } from '../../src/update/journal.ts';
import { ALL, type TakenAway, joined, takenAway } from '../../src/update/taken.ts';
import { pair, view, withHouse } from '../house/support/with-daemon.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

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
      return takenAway({ newer, older, since: 5, home: folder });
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
  const none = store.readTx((r) => takenAway({ newer: r, older: null, since: 5, home: folder }));
  assert.deepEqual(none, {
    taken: { features: [ALL] },
    unread: ['features', 'bots', 'automations', 'house', 'vault'],
  });
});

test('R-542: what was switched off or paused since the copy is found, and nothing that was switched on', async (t) => {
  const { store } = tempStore(t);
  const folder = dirname(tempRoot(t));
  await store.snapshotInto(join(folder, 'empty.db'));
  const read = (before: string, after: string): ReturnType<typeof takenAway> => {
    const [older, newer] = [before, after].map((sql, i) => {
      const path = join(folder, `${i}.db`);
      copyFileSync(join(folder, 'empty.db'), path);
      const db = new DatabaseSync(path);
      db.exec(sql);
      db.close();
      return openDatabase(path, { waitMs: 0 });
    });
    assert.ok(older !== undefined && newer !== undefined);
    try {
      return takenAway({ newer, older, since: 5, home: folder });
    } finally {
      older.close();
      newer.close();
    }
  };
  const part = (bot: string, on: 0 | 1): string =>
    `INSERT INTO feature_switches (feature, bot, is_on, created_at) VALUES ('trackers', '${bot}', ${on}, 1);`;
  const features = (before: string, after: string): string[] | undefined =>
    read(before, after).taken.features;
  assert.deepEqual(features('', part('', 0)), ['trackers']);
  assert.deepEqual(features('', part('cook', 0)), ['trackers/cook']);
  // It was off for all but one, and that one is off since.
  assert.deepEqual(features(part('', 0) + part('cook', 1), part('', 0)), ['trackers/cook']);
  assert.equal(features(part('', 0), part('', 1)), undefined);
  assert.equal(features(part('', 0), ''), undefined);
  assert.equal(features(part('', 0) + part('cook', 0), part('', 0)), undefined);
  // One that cannot be read counts as off, and the owner is told.
  assert.deepEqual(read('', 'DROP TABLE feature_switches;'), {
    ...{ taken: { features: [ALL] }, unread: ['features'] },
  });

  const work = (slug: string, enabled: 0 | 1, ...causes: string[]): string =>
    `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, holds, unread_count,
       failure_count, budget_hits, per_run_micro, per_day_micro, labels, space, created_at)
     VALUES ('primary', '${slug}', 'x', 1, ${enabled}, 'normal', 'user',
       '${JSON.stringify(causes.map((cause) => ({ cause, since: 1 })))}', 0, 0, 0, 0, 0,
       '{"spaces":["personal"],"private":false,"untrusted":false,"privateSources":[]}', 'personal', 1);`;
  const before =
    work('a', 1) +
    work('b', 1) +
    work('c', 1) +
    work('d', 0) +
    work('e', 1, 'owner') +
    work('f', 1, 'budget');
  const after =
    work('b', 0) +
    work('c', 1, 'budget', 'owner', 'device') +
    work('d', 1) +
    work('e', 1) +
    work('f', 1, 'budget');
  assert.deepEqual(read(before, after).taken, {
    automations: ['off primary/a', 'off primary/b', 'owner primary/c', 'device primary/c'],
  });
  assert.deepEqual(read(before, before), { taken: {}, unread: [] });
});

test('R-542: a part on trial and an automation that were switched off after the copy are off in the data of before', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  for (const slug of ['shop', 'tide', 'moon']) await app.put(automation({ slug }));
  const uses = (bot: string): boolean => d.store.readTx((r) => isOn(r, 'trackers', bot));
  const again = async (taken: TakenAway): Promise<void> => {
    d.store.tx((tx) => putAgain(tx, taken, 1));
    d.host.port('updates').takeAgain();
    const left = (): number => d.rows("SELECT value FROM meta WHERE key = 'update_again'").length;
    await until('it is done', () => left() === 0);
  };
  assert.deepEqual([uses('primary'), uses('cook')], [true, true]);
  // This build does not know all that a newer one has.
  await again({
    features: ['trackers/cook', 'not_yet_there'],
    automations: ['off primary/shop', 'owner primary/tide', 'off primary/not_there'],
  });
  assert.deepEqual([uses('primary'), uses('cook')], [true, false]);
  const now = await app.all();
  assert.deepEqual(
    ['shop', 'tide', 'moon'].map((slug) => {
      const a = now.find((one) => one.slug === slug);
      return [a?.enabled, a?.holds.map((h) => h.cause)];
    }),
    [
      [false, []],
      [true, ['owner']],
      [true, []],
    ],
  );
  await d.phone.change('POST', '/features/trackers', { on: true, bot: 'primary' });
  await again({ features: [ALL] });
  assert.deepEqual([uses('primary'), uses('cook')], [false, false]);
});

test('R-542: what works by itself is off before a house is asked that does not answer, and nothing goes on before that', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  await app.put(automation({ slug: 'shop' }));
  const updates = d.host.port('updates');
  const again = (): string =>
    d
      .rows("SELECT value FROM meta WHERE key = 'update_again'")
      .map((row) => String(row['value']))
      .join();
  const resume = () =>
    d.phone.change('POST', '/resume', {
      authority: d.phone.own({ kind: 'resume' }) as unknown as JsonObject,
    });
  await d.phone.change('POST', '/pause', {});

  let asked = 0;
  updates.onAgain('bots', () => {
    asked += 1;
    return asked === 1 ? Promise.reject(new Error('the disk is full')) : Promise.resolve();
  });
  d.store.tx((tx) => putAgain(tx, { bots: ['travel'] }, 1));
  updates.takeAgain();
  await until('it was tried', () => d.lines.some((l) => l.includes('update.again')));
  await assert.rejects(resume(), /"reason":"update_settles"/);
  await d.waited(60_000);
  await until('it is tried again within the minute', () => again() === '');

  const house = Promise.withResolvers<undefined>();
  updates.onAgain('house', () => house.promise);
  try {
    // As an earlier build may have written it, in another order.
    d.store.tx((tx) => putAgain(tx, { house: ['dev_1'], automations: ['owner primary/shop'] }, 1));
    updates.takeAgain();
    await until('it rests', () => !again().includes('automations'));
    assert.deepEqual(
      (await app.one('shop')).holds.map((h) => h.cause),
      ['owner'],
    );
    assert.match(again(), /dev_1/);
    // The house may be out of reach for days, and nothing in it works by itself.
    await resume();

    // It still gives no answer, and what failed beside it has its second try within the minute all the same.
    await d.phone.change('POST', '/pause', {});
    asked = 0;
    d.store.tx((tx) => putAgain(tx, { house: ['dev_1'], bots: ['travel'] }, 1));
    updates.takeAgain();
    await until('it was tried once more', () => asked === 1);
    await assert.rejects(resume(), /"reason":"update_settles"/);
    await d.waited(60_000);
    await until('the bots rest', () => !again().includes('bots'));
    assert.match(again(), /dev_1/);
    await resume();
  } finally {
    house.resolve(undefined);
  }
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
