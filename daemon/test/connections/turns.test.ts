import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PER_MINUTE, Turns } from '../../src/connections/turns.ts';
import { FakeClock } from '../support/fake-clock.ts';

const ID = 'acc_1';
const { signal } = new AbortController();

test('turns.told: whoever waits hears until when, also behind another one, and that it is over', async () => {
  const clock = new FakeClock();
  const turns = new Turns(clock);
  const heard: Record<string, (number | null)[]> = { free: [], first: [], behind: [], late: [], other: [] };
  const next = (who: string, of = ID, end = signal): Promise<void> =>
    turns.next(of, end, (until) => heard[who]?.push(until));
  for (let n = 0; n < PER_MINUTE; n += 1) await next('free');
  const until = clock.now() + 60_000;
  const stopped = new AbortController();
  const both = [next('first'), next('behind')];
  await clock.advance(20_000);
  const late = next('late', ID, stopped.signal);
  await next('other', 'acc_2');
  assert.deepEqual(heard, { free: [], first: [until], behind: [until], late: [until], other: [] });
  // Whoever is stopped leaves the queue, and the others stay in it.
  stopped.abort();
  await assert.rejects(late, /was ended/);
  await clock.advance(40_000);
  await Promise.all(both);
  assert.deepEqual([heard['first'], heard['behind'], heard['late']], Array(3).fill([until, null]));
});

test('turns.told: a wait of less than a second is over before anybody has read of it', async () => {
  const clock = new FakeClock();
  const turns = new Turns(clock);
  const heard: (number | null)[] = [];
  turns.quiet(ID, 999);
  const next = turns.next(ID, signal, (until) => heard.push(until));
  await clock.advance(999);
  await next;
  assert.deepEqual(heard, []);
});
