import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ability, Value } from '../../src/house/model.ts';
import { fakeHouse, prt } from './support/fake-house.ts';

const MINUTE = 60_000;

/** A house with one thing that cannot stop, and what it leaves in the store. */
async function flapping(t: Parameters<typeof fakeHouse>[0]) {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'Motion', kind: 'sensor', told: { sensor: { motion: false, contact: true } } })
        .has(2, { name: 'Plug', kind: 'plug', told: { power: 'off' } })
        .has(3, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } })
        .has(4, {
          name: 'Kitchen',
          kind: 'sensor',
          told: { sensor: { smoke: false, leak: false, gas: false } },
        })
        .has(5, {
          name: 'Alarm',
          kind: 'alarm',
          told: { mode: 'armed' },
          limits: { modes: ['armed', 'off'] },
        })
        .has(6, { name: 'Garage', kind: 'garage', told: { cover: { position: 0, moving: false } } }),
  });
  const events = (): number =>
    h.store.readTx((r) =>
      Number(r.prepare("SELECT count(*) AS n FROM events WHERE type = 'house.changed'").get([])?.['n']),
    );
  // The first word of each thing is no turn.
  const of = (n: number) => h.log_().filter((r) => r['part_id'] === prt(n) && r['value_from'] !== null);
  const tells = async (n: number, a: Ability, v: Value, ms = 1_000): Promise<void> => {
    h.driver.tells(n, a, v);
    await h.clock.advance(ms);
  };
  return { ...h, events, of, tells };
}

test('house.flaps: of one thing a minute keeps the first turns and the last one, and counts the rest', async (t) => {
  const h = await flapping(t);
  const before = h.events();
  for (let s = 1; s <= 30; s++) await h.tells(2, 'power', s % 2 === 1 ? 'on' : 'off');
  assert.equal(h.of(2).length, 6);
  assert.equal(h.events() - before, 6);
  // What it is now is always there, for who looks and for who asks.
  h.driver.tells(2, 'power', 'on');
  await h.clock.advance(1);
  assert.equal(h.part(2)?.state[0]?.value, 'on');
  assert.equal(h.live.last.get(prt(2))?.parts[0]?.state[0]?.value, 'on');
  await h.clock.advance(MINUTE);
  const rows = h.of(2);
  assert.equal(rows.length, 7);
  assert.equal(h.events() - before, 7);
  const last = rows.at(-1);
  assert.deepEqual(
    [last?.['value_from'], last?.['value_to'], last?.['cause'], last?.['left_out']],
    ['"off"', '"on"', 'switch', 24],
  );
  assert.deepEqual(
    rows.slice(0, 6).map((r) => r['left_out']),
    Array(6).fill(null),
  );
  // The next minute is a new one, and nothing is left waiting when it is quiet.
  await h.tells(2, 'power', 'off');
  assert.equal(h.of(2).length, 8);
  await h.clock.advance(2 * MINUTE);
  assert.equal(h.of(2).length, 8);
});

test('house.flaps: an hour of motion that never rests is a few hundred rows and not thousands', async (t) => {
  const h = await flapping(t);
  const before = h.events();
  for (let s = 0; s < 3_600; s++) {
    h.driver.tells(1, 'sensor', { motion: s % 2 === 0, contact: true });
    await h.clock.advance(1_000);
  }
  await h.clock.advance(MINUTE);
  assert.ok(h.of(1).length <= 7 * 61, String(h.of(1).length));
  assert.ok(h.events() - before <= 7 * 61);
  const left = h.of(1).reduce((n, r) => n + Number(r['left_out'] ?? 0), 0);
  assert.equal(h.of(1).length + left, 3_600, 'each turn is a row or is counted');
});

test('house.flaps: no change of a lock, a contact, an alarm, a door, smoke, gas or water is ever left out', async (t) => {
  const h = await flapping(t);
  const flap: [number, Ability, (on: boolean) => Value][] = [
    [1, 'sensor', (on) => ({ motion: false, contact: on })],
    [3, 'lock', (on) => (on ? 'locked' : 'unlocked')],
    [4, 'sensor', (on) => ({ smoke: !on, leak: false, gas: false })],
    [4, 'sensor', (on) => ({ smoke: false, leak: !on, gas: false })],
    [4, 'sensor', (on) => ({ smoke: false, leak: false, gas: !on })],
    [5, 'mode', (on) => (on ? 'armed' : 'off')],
    [6, 'cover', (on) => ({ position: on ? 0 : 50, moving: false })],
  ];
  for (const [n, ability, value] of flap) {
    const [rows, events] = [h.of(n).length, h.events()];
    for (let i = 0; i < 40; i++) await h.tells(n, ability, value(i % 2 === 1), 100);
    assert.deepEqual([h.of(n).length - rows, h.events() - events], [40, 40], `${n} ${ability}`);
  }
});

test('house.flaps: what the owner does is never left out, and it stands behind what came before it', async (t) => {
  const h = await flapping(t);
  for (let s = 1; s <= 11; s++) await h.tells(2, 'power', s % 2 === 1 ? 'on' : 'off', 100);
  assert.equal(h.of(2).length, 6);
  await h.house.ended(h.act(2, 'power', 'off'));
  const rows = h.of(2);
  assert.deepEqual(
    rows.slice(-2).map((r) => [r['cause'], r['value_to'], r['left_out']]),
    [
      ['switch', '"on"', 4],
      ['you:dev_1', '"off"', null],
    ],
  );
  // The program goes away in the middle: what was held back is written and not lost.
  for (let s = 1; s <= 9; s++) await h.tells(2, 'power', s % 2 === 1 ? 'on' : 'off', 100);
  const held = h.of(2).length;
  h.host.dies();
  await h.clock.advance(1);
  assert.equal(h.of(2).length, held + 1);
});
