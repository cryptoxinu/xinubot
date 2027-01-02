import assert from 'node:assert/strict';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MatterStorage } from '../../src/house/local/matter/storage.ts';
import { Things } from '../../src/house/local/things.ts';
import { simulatedHost } from '../../src/house/simulated-host.ts';
import { keepHouseSmall } from '../../src/house/upkeep.ts';
import { tempRoot, tempStore } from '../support/temp-store.ts';
import { fakeHouse, prt } from './support/fake-house.ts';
import { secrets } from './support/program.ts';

const DAY = 86_400_000;

test('house.upkeep: after 30 days a day is one row of counts with the watt-hours of a meter, and after 13 months nothing', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Kettle', kind: 'plug', told: { power: 'off', energy: { watts: 0 } } }),
  });
  h.store.tx((x) => {
    x.prepare('DELETE FROM house_log').run([]);
    const put = x.prepare(
      `INSERT INTO house_log (at, part_id, ability, value_from, value_to, cause, result, created_at)
       VALUES (?, ?, ?, ?, ?, 'switch', 'told', 0)`,
    );
    // A day whose start no zone moves into another one by more than half a day.
    const noon = Math.floor(h.clock.now() / DAY) * DAY - 40 * DAY + DAY / 2;
    put.run([noon, prt(1), 'power', '"off"', '"on"']);
    put.run([noon, prt(1), 'energy', '{"watts":0}', '{"watts":2000}']);
    put.run([noon + 1_800_000, prt(1), 'energy', '{"watts":2000}', '{"watts":0}']);
    put.run([h.clock.now() - DAY, prt(1), 'power', '"on"', '"off"']);
  });
  const run = (): void => h.store.tx((x) => keepHouseSmall(x, h.clock.now()));
  const days = () => h.store.readTx((r) => r.prepare('SELECT * FROM house_days').all([]));
  run();
  run();
  const [day, ...more] = days();
  assert.deepEqual([day?.['counts'], day?.['meter_sum'], more.length], ['{"power":1,"energy":2}', 1000, 0]);
  assert.equal(h.log_().length, 1);
  h.store.tx((x) => x.prepare("UPDATE house_days SET day = '2001-01-01'").run([]));
  run();
  assert.deepEqual(days(), []);
});

test('house.upkeep: what still ends when the data folder is taken away does not bring it back', async (t) => {
  const { clock, log } = tempStore(t);
  const data = tempRoot(t);
  const dir = join(data, 'house');
  const host = simulatedHost({ dir, clock, log: () => log, approvals: () => ({ epoch: 1, keys: [] }) });
  t.after(host.close);
  assert.equal(await host.mark(), null);
  new Things({ dir, clock }).link('fabric');
  const storage = await MatterStorage.open({ dir, clock, secrets: secrets() });
  storage.space('controller').set(['nodes'], 'a', 1);
  await storage.close();
  assert.equal(existsSync(data), false);

  mkdirSync(data);
  new Things({ dir, clock }).link('fabric');
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('house.upkeep: a meter that did not know for a while does not keep the old log of the house', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Kettle', kind: 'plug', told: { power: 'off', energy: { watts: 0 } } })
        .has(2, { name: 'Desk lamp', kind: 'light', told: { power: 'off' } }),
  });
  for (const value of [{ watts: 2_000 }, null, { watts: 5 }]) {
    await h.clock.advance(16 * 60_000);
    h.driver.tells(1, 'energy', value);
  }
  h.driver.tells(2, 'power', 'on');
  await h.clock.advance(1);
  const told = h.log_().filter((l) => l['ability'] === 'energy');
  assert.deepEqual(told.map((l) => l['value_to']).slice(-3), ['{"watts":2000}', 'null', '{"watts":5}']);
  await h.clock.advance(40 * DAY);
  h.store.tx((x) => keepHouseSmall(x, h.clock.now()));
  assert.deepEqual(h.log_(), []);
  const days = h.store.readTx((r) => r.prepare('SELECT DISTINCT part_id FROM house_days').all([]));
  assert.deepEqual(days.map((d) => d['part_id']).sort(), [prt(1), prt(2)]);
});
