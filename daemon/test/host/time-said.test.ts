import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TimeSaid } from '../../src/host/time-said.ts';
import { FakeClock } from '../support/fake-clock.ts';

const MINUTE = 60_000;
const dated = (at: number): string => new Date(at).toUTCString();

test('host.clock: one that agrees with the Mac says that its clock is right, and that it is wrong only two say that agree', () => {
  const clock = new FakeClock();
  const said = new TimeSaid(clock);
  assert.deepEqual([said.offMs(), said.waitsFor()], [null, 'first']);
  const late = (): string => dated(clock.now() - 10 * MINUTE);
  said.heard('one', late(), clock.now());
  said.heard('one', late(), clock.now());
  assert.deepEqual([said.offMs(), said.waitsFor()], [null, 'second'], 'the same one twice is one');
  said.heard('one', dated(clock.now()), clock.now());
  assert.deepEqual([said.offMs(), said.waitsFor()], [0, null]);
  said.heard('two', dated(clock.now()), clock.now());
  assert.equal(said.offMs(), 0);
  said.heard('two', dated(clock.now() - 10 * MINUTE), clock.now());
  assert.deepEqual([said.offMs(), said.waitsFor()], [null, 'agreement'], 'they contradict each other');
  said.heard('one', dated(clock.now() - 10 * MINUTE), clock.now());
  assert.ok(Math.abs((said.offMs() ?? 0) - 10 * MINUTE) <= 1000, 'the clock goes ahead by ten minutes');
});

test('host.clock: what says too little counts for nothing, and what was said before the clock was set neither', async () => {
  const clock = new FakeClock();
  const said = new TimeSaid(clock);
  for (const who of ['one', 'two']) {
    said.heard(who, null, clock.now());
    said.heard(who, 'yesterday, I think', clock.now());
    said.heard(who, dated(clock.now()), clock.now() - MINUTE);
  }
  assert.equal(said.offMs(), null);
  const both = (): void => ['one', 'two'].forEach((who) => said.heard(who, dated(clock.now()), clock.now()));
  both();
  assert.equal(said.offMs(), 0);
  clock.set(10 * MINUTE);
  assert.equal(said.offMs(), null, 'the clock was set');
  both();
  await clock.advance(25 * 60 * MINUTE);
  assert.equal(said.offMs(), 0, 'one that is asked once a day counts until the next day');
  await clock.advance(24 * 60 * MINUTE);
  assert.equal(said.offMs(), null, 'that was the day before yesterday');
});

test('host.clock: the names of one company are one voice', () => {
  const clock = new FakeClock();
  const said = new TimeSaid(clock);
  const late = dated(clock.now() - 10 * MINUTE);
  for (const who of ['github.com', 'release-assets.githubusercontent.com', 'api.github.com'])
    said.heard(who, late, clock.now());
  assert.equal(said.waitsFor(), 'second');
  said.heard('api.example.com', late, clock.now());
  assert.ok(Math.abs((said.offMs() ?? 0) - 10 * MINUTE) <= 1000);
});
