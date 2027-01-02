import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HomeSeen, LOOKED_EVERY_MS, UNKNOWN_MOST_MS } from '../../src/desk/home.ts';
import { FakeClock } from '../support/fake-clock.ts';

function lab() {
  const clock = new FakeClock();
  const x = { clock, isKnown: true, asked: 0, kept: { unknownSince: null as number | null } };
  const seen = (): HomeSeen =>
    new HomeSeen({
      ...{ clock, kept: x.kept },
      ask: () => {
        x.asked += 1;
        return Promise.resolve(x.isKnown);
      },
    });
  return Object.assign(x, { seen });
}

test('home.unknown: a guest may go out for a day while nobody knows the address, and not after it', async () => {
  const x = lab();
  const home = x.seen();
  assert.equal(await home.mayGoOut(), true);
  assert.equal(home.isUnknown, false);
  x.isKnown = false;
  assert.equal(await home.mayGoOut(), true, 'the first day has begun');
  assert.equal(home.isUnknown, true);
  await x.clock.advance(UNKNOWN_MOST_MS - 1);
  assert.equal(await home.mayGoOut(), true);
  await x.clock.advance(1);
  assert.equal(await home.mayGoOut(), false);
  // With a restart in between it is the same day.
  assert.equal(await x.seen().mayGoOut(), false);
  x.isKnown = true;
  assert.equal(await home.mayGoOut(), true);
  assert.equal(home.isUnknown, false);
});

test('home.unknown: a clock that is set back makes the day no longer than a day', async () => {
  const x = lab();
  const home = x.seen();
  x.isKnown = false;
  await home.mayGoOut();
  x.clock.set(-30 * UNKNOWN_MOST_MS);
  assert.equal(await home.mayGoOut(), true);
  await x.clock.advance(UNKNOWN_MOST_MS);
  assert.equal(await home.mayGoOut(), false);
});

test('home.looked: it is asked for every six hours, until the bot ends', async () => {
  const x = lab();
  const home = x.seen();
  await home.begin();
  assert.equal(x.asked, 1);
  await x.clock.advance(2 * LOOKED_EVERY_MS);
  assert.equal(x.asked, 3);
  home.close();
  await x.clock.advance(2 * LOOKED_EVERY_MS);
  assert.deepEqual([x.asked, x.clock.waiting], [3, 0]);
});

test('home.looked: removing a guest cancels discovery and discards its late answer', async () => {
  const clock = new FakeClock();
  const late = Promise.withResolvers<boolean>();
  let asked = 0;
  const home = new HomeSeen({
    clock,
    kept: { unknownSince: null },
    ask: () => (++asked === 1 ? late.promise : Promise.resolve(true)),
  });
  const first = home.begin();
  assert.deepEqual(clock.due, [LOOKED_EVERY_MS]);
  home.stop();
  assert.equal(clock.waiting, 0);
  await clock.advance(2 * LOOKED_EVERY_MS);
  assert.deepEqual([asked, clock.waiting], [1, 0]);
  await home.begin();
  await home.begin();
  late.resolve(false);
  await first;
  assert.deepEqual([asked, clock.waiting, home.isUnknown], [2, 1, false]);
  await clock.advance(2 * LOOKED_EVERY_MS);
  assert.deepEqual([asked, clock.waiting], [4, 1]);
  home.close();
  await home.begin();
  await clock.advance(2 * LOOKED_EVERY_MS);
  assert.deepEqual([asked, clock.waiting], [4, 0]);
});
