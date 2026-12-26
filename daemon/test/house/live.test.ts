import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ability, Value } from '../../src/house/model.ts';
import { keepHouseSmall } from '../../src/house/upkeep.ts';
import { type FakeDriver, fakeHouse, prt } from './support/fake-house.ts';

const PARTS = 40;
const MB = 1024 * 1024;
const DAY = 24 * 3_600_000;

/** What a house of 40 things tells: thermometers and meters every minute, motion and lamps now and then. */
function has(d: FakeDriver): void {
  for (let n = 1; n <= PARTS; n++)
    if (n <= 12)
      d.has(n, { name: `Thermometer ${n}`, kind: 'sensor', told: { sensor: { temperature: 200 } } });
    else if (n <= 20) d.has(n, { name: `Motion ${n}`, kind: 'sensor', told: { sensor: { motion: false } } });
    else if (n <= 30)
      d.has(n, { name: `Plug ${n}`, kind: 'plug', told: { power: 'on', energy: { watts: 50 } } });
    else d.has(n, { name: `Lamp ${n}`, kind: 'light', told: { power: 'off', level: 50 } });
}

test('house.size: 40 things that tell all day are less than 5 MB together, and what they measure is no event', async (t) => {
  const h = await fakeHouse(t, { has });
  const sizeOf = (): Record<string, number> =>
    Object.fromEntries(
      h.store
        .readTx((r) =>
          r
            .prepare(
              `SELECT CASE WHEN name LIKE '%event%' THEN 'events' ELSE 'house' END AS what, sum(pgsize) AS n
                 FROM dbstat WHERE name LIKE '%house%' OR name LIKE '%event%' GROUP BY 1`,
            )
            .all([]),
        )
        .map((r) => [String(r['what']), Number(r['n'])]),
    );
  const count = (sql: string): number => h.store.readTx((r) => Number(r.prepare(sql).get([])?.['n']));
  const before = sizeOf();
  const seen = h.live.count;
  const minutes = DAY / 60_000;
  const start = h.clock.now();
  // An hour of words in one change of the store: a commit for each would only try the disk of who runs this.
  for (let hour = 0; hour < minutes / 60; hour++) {
    h.store.tx((x) => {
      for (let m = hour * 60; m < (hour + 1) * 60; m++) {
        const tells = (n: number, ability: Ability, value: Value): void =>
          h.house.acts.told(x, { part: prt(n), ability, value, at: start + m * 60_000, source: 'told' });
        for (let n = 1; n <= 12; n++) tells(n, 'sensor', { temperature: 200 + ((m * 3 + n) % 40) });
        for (let n = 21; n <= 30; n++) tells(n, 'energy', { watts: 50 + ((m * 17 + n) % 90) });
        // Somebody walks through each room 60 times a day, and switches each lamp ten times.
        for (let n = 13; n <= 20; n++) if (m % 12 === n % 12) tells(n, 'sensor', { motion: m % 24 < 12 });
        for (let n = 31; n <= PARTS; n++)
          if (m % 72 === n % 72) tells(n, 'power', m % 144 < 72 ? 'on' : 'off');
      }
    });
    await h.clock.advance(60 * 60_000);
  }
  const after = sizeOf();
  const grown =
    Object.values(after).reduce((a, b) => a + b, 0) - Object.values(before).reduce((a, b) => a + b, 0);
  t.diagnostic(`a day: ${(grown / MB).toFixed(2)} MB, ${JSON.stringify(after)}`);
  assert.ok(grown < 5 * MB, `${(grown / MB).toFixed(1)} MB`);
  assert.ok(h.live.count - seen >= (22 * minutes) / 60, 'who looks is told each time');

  // The log has a number of a part four times an hour at most, and each of the turns.
  const numbers = count(
    `SELECT max(n) AS n FROM (SELECT count(*) AS n FROM house_log WHERE ability = 'energy' GROUP BY part_id)`,
  );
  assert.ok(numbers <= 24 * 4 + 1 && numbers > 90, String(numbers));
  const turns = 8 * 120 + 10 * 20;
  const events = count(`SELECT count(*) AS n FROM events WHERE type = 'house.changed'`);
  assert.ok(Math.abs(events - turns) < 60, `${events} events for ${turns} turns`);
  // The present value is there for who comes back.
  assert.deepEqual(h.part(21)?.state.find((s) => s.ability === 'energy')?.value, {
    watts: 50 + (((minutes - 1) * 17 + 21) % 90),
  });

  // After 30 days nothing of it is left.
  h.store.tx((x) => keepHouseSmall(x, h.clock.now() + 31 * DAY));
  assert.equal(count('SELECT count(*) AS n FROM house_log'), 0);
  assert.equal(h.part(1)?.id, prt(1));
});
