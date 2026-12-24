import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepHouseSmall } from '../../src/house/upkeep.ts';
import { fakeHouse, prt } from './support/fake-house.ts';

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
