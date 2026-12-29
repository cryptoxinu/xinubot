import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Helper } from '../../src/helper/client.ts';
import type { HostLevel } from '../../src/installation/index.ts';
import { HeavyTurns, readLevel } from '../../src/installation/level.ts';
import { FakeClock } from '../support/fake-clock.ts';

const MINUTE = 60_000;

/** The lock of one host as each Xinu Host there asks for it: whoever has it has it alone. */
class HostLock {
  holder: string | null = null;
  helperOf(name: string): Helper {
    const call = (_: string, { on }: { on: boolean }): Promise<{ state: string }> => {
      if (this.holder !== null && this.holder !== name) return Promise.resolve({ state: 'taken' });
      this.holder = on ? name : null;
      return Promise.resolve({ state: on ? 'held' : 'free' });
    };
    return { call } as unknown as Helper;
  }
}
function twoAt(lock: HostLock, clock: FakeClock, level: HostLevel = 'amber') {
  const turnsOf = (name: string): HeavyTurns =>
    new HeavyTurns({
      ...{ helper: () => lock.helperOf(name), clock, level: () => level },
      isOwn: () => name === 'own',
    });
  return { own: turnsOf('own'), hosted: turnsOf('hosted') };
}
/** What it came to, or that it still waits. */
function watched<T>(work: Promise<T>): { now: T | 'waits' } {
  const seen: { now: T | 'waits' } = { now: 'waits' };
  void work.then((value) => (seen.now = value));
  return seen;
}

test('heavy.one_at_a_time: the second of two installations begins only when the first lets go', async () => {
  const [lock, clock] = [new HostLock(), new FakeClock()];
  const { own, hosted } = twoAt(lock, clock);
  const done = await own.take();
  const second = watched(hosted.take());
  await clock.advance(MINUTE);
  assert.deepEqual([lock.holder, second.now], ['own', 'waits']);
  done?.();
  await clock.advance(10_000);
  assert.deepEqual([lock.holder, typeof second.now], ['hosted', 'function']);
});

test('heavy.waiter_goes_on: who waits gets the lock at the end of a slice, and gives up after ten minutes of a busy host', async () => {
  const [lock, clock] = [new HostLock(), new FakeClock()];
  const { own, hosted } = twoAt(lock, clock);
  const [first, more] = [await own.take(), await own.take()];
  const second = watched(hosted.take());
  await clock.advance(3 * MINUTE);
  assert.deepEqual(
    [lock.holder, typeof second.now],
    ['hosted', 'function'],
    'the slice of the first has ended',
  );
  first?.();
  more?.();

  lock.holder = 'a build of the operator';
  const late = watched(twoAt(lock, clock).hosted.take());
  await clock.advance(9 * MINUTE);
  assert.equal(late.now, 'waits');
  await clock.advance(2 * MINUTE);
  assert.equal(late.now, null, 'it is put off');
  const calm = watched(twoAt(lock, clock, 'green').hosted.take());
  await clock.advance(11 * MINUTE);
  assert.equal(typeof calm.now, 'function', 'a calm host has room for both');
});

test('heavy.own_never_held_up: a hosted one that never lets go of the lock costs the own one a slice, and no more', async () => {
  const [lock, clock] = [new HostLock(), new FakeClock()];
  lock.holder = 'hosted';
  const turns = twoAt(lock, clock).own;
  const own = watched(turns.take());
  await clock.advance(MINUTE);
  assert.equal(own.now, 'waits');
  await clock.advance(1.5 * MINUTE);
  assert.equal(typeof own.now, 'function');

  const next = watched(turns.take());
  await clock.advance(1);
  assert.equal(typeof next.now, 'function', 'it is not waited for a second time');
  // It has let go, so whoever has the lock after that is waited for again.
  lock.holder = null;
  (await turns.take())?.();
  for (const one of [own, next]) if (typeof one.now === 'function') one.now();
  await clock.advance(1);
  lock.holder = 'hosted';
  const later = watched(turns.take());
  await clock.advance(MINUTE);
  assert.equal(later.now, 'waits');
});

test('level.unreadable_is_red: a Xinu Host that says no level counts as the worst', async () => {
  const says = (call: () => Promise<unknown>): Helper => ({ call }) as unknown as Helper;
  assert.equal(await readLevel(says(() => Promise.resolve({ level: 'amber' }))), 'amber');
  assert.equal(await readLevel(says(() => Promise.reject(new Error('away')))), 'red');
});
