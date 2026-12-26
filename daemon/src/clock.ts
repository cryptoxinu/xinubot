import type { Clock } from './ports.ts';

/** The longest wait of a platform timer. A longer one is made of several; past it, the platform fires at once. */
const LONGEST = 2 ** 31 - 1;

/** The only place that reads the time or sets a timer; a lint rule keeps it so. */
export const systemClock: Clock = {
  now: () => Date.now(),
  elapsed: () => performance.now(),
  setTimer(ms, fn) {
    let timer: NodeJS.Timeout;
    const wait = (left: number): void => {
      timer = setTimeout(
        () => (left > LONGEST ? wait(left - LONGEST) : fn()),
        Math.min(Math.max(left, 0), LONGEST),
      );
    };
    wait(ms);
    return { cancel: () => clearTimeout(timer) };
  },
};

/** For long work in slices: whatever else is ready in this process has its turn before the next one. */
export const othersFirst = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A wait that `signal` cuts short. It leaves nothing behind on a signal that lives longer. */
export function pause(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = (): void => {
      timer.cancel();
      signal?.removeEventListener('abort', end);
      resolve();
    };
    const timer = clock.setTimer(ms, end);
    if (signal?.aborted === true) end();
    else signal?.addEventListener('abort', end, { once: true });
  });
}

/** Settles as `work` does, or throws what `late` makes when `ms` pass first. */
export function withDeadline<T>(clock: Clock, ms: number, work: Promise<T>, late: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = clock.setTimer(ms, () => reject(late()));
    work.then(resolve, reject).finally(() => timer.cancel());
  });
}
