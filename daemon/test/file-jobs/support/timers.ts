import type { TestContext } from 'node:test';
import { systemClock } from '../../../src/clock.ts';

type Timer = ReturnType<typeof systemClock.setTimer>;
/** The timers of the clock that the module has, and which of them still wait. */
export function watchTimers(t: TestContext): { set: number; open: Set<Timer> } {
  const all = { set: 0, open: new Set<Timer>() };
  const own = systemClock.setTimer.bind(systemClock);
  t.mock.method(systemClock, 'setTimer', (ms: number, fn: () => void) => {
    all.set += 1;
    const timer = own(ms, () => {
      all.open.delete(one);
      fn();
    });
    const one: Timer = {
      cancel: () => {
        all.open.delete(one);
        timer.cancel();
      },
    };
    all.open.add(one);
    return one;
  });
  return all;
}
