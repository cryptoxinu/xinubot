import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TimeSaid } from '../../src/host/time-said.ts';
import { FakeClock } from '../support/fake-clock.ts';

const MINUTE = 60_000;
const dated = (at: number): string => new Date(at).toUTCString();

test('host.clock: two providers that agree say how far the clock is off, and one alone or two that differ say nothing', async () => {
  const clock = new FakeClock();
  const said = new TimeSaid(clock);
  assert.equal(said.offMs(), null);
  said.heard('one', dated(clock.now()), clock.now());
  said.heard('one', dated(clock.now()), clock.now());
  assert.equal(said.offMs(), null, 'the same one twice is one');
  said.heard('two', dated(clock.now()), clock.now());
  assert.equal(said.offMs(), 0);
  said.heard('two', dated(clock.now() - 10 * MINUTE), clock.now());
  assert.equal(said.offMs(), null, 'they contradict each other');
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
  assert.equal(said.offMs(), null, 'that was yesterday');
});
