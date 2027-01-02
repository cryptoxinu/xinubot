import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkSlot } from '@matter/general';
import { AT_ONCE, Turns } from '../../src/house/local/matter/turns.ts';
import { Things } from '../../src/house/local/things.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { tempRoot } from '../support/temp-store.ts';

/** As the ruling has it (R-624), and not as the code does. */
const THREE_S = 3_000;

/** Turns for the devices of `ranks`, and who has had one, in order. */
function made(ranks: Record<string, number>) {
  const clock = new FakeClock();
  const turns = new Turns(clock, (id) => ranks[id] ?? null);
  const began: string[] = [];
  const slots = new Map<string, WorkSlot>();
  const asks = (id: string, abort?: AbortSignal): Promise<void> =>
    turns.take(id, abort).then((slot) => {
      began.push(id);
      slots.set(id, slot);
    });
  const ends = async (id: string): Promise<void> => {
    slots.get(id)?.close();
    await clock.advance(0);
  };
  return { clock, turns, began, asks, ends };
}

test('house.turns: a few at a time, what was used last first, and nobody before all are known', async () => {
  const { clock, turns, began, asks, ends } = made({ a: 0, b: 0, c: 0, d: 1, e: -5, f: -9, g: 0 });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) void asks(id);
  await clock.advance(0);
  assert.deepEqual(began, [], 'the order is not known yet');
  turns.open();
  await clock.advance(0);
  assert.equal(AT_ONCE, 4);
  assert.deepEqual(began, ['f', 'e', 'a', 'b']);
  await ends('a');
  assert.deepEqual(began.slice(4), ['c']);
  // One that ends twice leaves one place.
  await ends('a');
  assert.deepEqual(began.slice(5), []);
  await ends('b');
  await ends('c');
  assert.deepEqual(began.slice(5), ['g', 'd'], 'a sleeper comes last');
});

test('house.turns: one that is silent keeps its place for three seconds, and one that is given up keeps none', async () => {
  const { clock, turns, began, asks } = made({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 });
  turns.open();
  for (const id of ['a', 'b', 'c', 'd']) void asks(id);
  const stop = new AbortController();
  const given = assert.rejects(asks('e', stop.signal), /gone/);
  void asks('f');
  await clock.advance(THREE_S - 1);
  assert.equal(began.length, 4);
  stop.abort(new Error('gone'));
  await given;
  await clock.advance(1);
  assert.deepEqual(began.slice(4), ['f']);
  await assert.rejects(asks('a', stop.signal), /gone/);
});

test('house.turns: what somebody waits for begins at once, whoever else is under way', async () => {
  const { clock, turns, began, asks } = made({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 });
  turns.open();
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) void asks(id);
  await clock.advance(0);
  const tap = Promise.withResolvers<void>();
  const work = turns.hurry('f', () => tap.promise);
  await clock.advance(0);
  assert.deepEqual(began.slice(4), ['f'], 'it waited already');
  await asks('f');
  assert.equal(began.length, 6, 'and it is asked for while the tap is under way');
  tap.resolve();
  await work;
  void asks('f');
  await clock.advance(0);
  assert.equal(began.length, 6, 'after it, it has its turn like all others');
  await asks('new');
  assert.equal(began.at(-1), 'new', 'one that is being added is no part of the queue');
});

test('house.turns: what was used last is known by the hour of the clock, also after a restart', async (t) => {
  const clock = new FakeClock();
  const HOUR = 3_600_000;
  const dir = tempRoot(t);
  const things = new Things({ dir, clock });
  for (const id of ['a', 'b']) things.part(id, 'x');
  await clock.advance(HOUR - (clock.now() % HOUR) + 55 * 60_000);
  things.used('a');
  await clock.advance(10 * 60_000);
  things.used('b');
  await clock.advance(15 * 60_000);
  things.used('a');
  const again = new Things({ dir, clock });
  const hour = clock.now() - 20 * 60_000;
  assert.deepEqual([again.usedAt('a'), again.usedAt('b')], [hour, hour]);
});
