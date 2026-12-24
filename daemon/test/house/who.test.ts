import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Cause } from '../../src/house/acts.ts';
import { keepHouseSmall } from '../../src/house/upkeep.ts';
import { fakeHouse, prt } from './support/fake-house.ts';

const DAY = 86_400_000;
const BY: readonly Cause[] = ['you:dev_1', 'bot:run_1', 'rule:occ_1', 'switch', 'maker'];

test('house.state: of 200 changes each row says who, and they go with the house or after 30 days (ST-315)', async (t) => {
  const h = await fakeHouse(t, {
    has(d) {
      for (let i = 1; i <= 40; i++) d.has(i, { name: `Lamp ${i}`, kind: 'light', told: { power: 'off' } });
    },
  });
  h.store.tx((x) => x.prepare('DELETE FROM house_log').run([]));
  const expected: string[] = [];
  for (const [round, by] of BY.entries()) {
    const value = round % 2 === 0 ? 'on' : 'off';
    for (let i = 1; i <= 40; i++) {
      if (by === 'switch' || by === 'maker') h.driver.tells(i, 'power', value, by);
      else h.store.tx((x) => h.house.start(x, [{ part: prt(i), ability: 'power', value }], by));
      expected.push(`${prt(i)} ${by} "${value}"`);
    }
    // Longer than what a device does after an act counts as the act's.
    await h.clock.advance(60_000);
  }
  const said = h.log_().map((r) => `${String(r['part_id'])} ${String(r['cause'])} ${String(r['value_to'])}`);
  assert.equal(said.length, 200);
  assert.deepEqual(said.sort(), expected.sort());

  await h.clock.advance(31 * DAY);
  h.store.tx((x) => keepHouseSmall(x, h.clock.now()));
  assert.equal(h.log_().length, 0);
  const days = h.store.readTx((r) => r.prepare('SELECT * FROM house_days').all([]));
  assert.ok(days.length >= 40);
  let sum = 0;
  for (const d of days) {
    const counts = JSON.parse(String(d['counts'])) as Record<string, number>;
    assert.deepEqual([Object.keys(counts), d['meter_sum']], [['power'], null]);
    sum += counts['power'] ?? 0;
  }
  assert.equal(sum, 200);

  await h.house.removeAll();
  for (const table of ['house', 'house_devices', 'house_parts', 'house_state', 'house_log', 'house_days'])
    assert.equal(h.store.readTx((r) => r.prepare(`SELECT * FROM ${table}`).all([])).length, 0, table);
});
