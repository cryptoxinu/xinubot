import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { TestContext } from 'node:test';

const ends = new WeakMap<TestContext, (() => unknown)[]>();

/**
 * Does this when the test has ended: the last one first, each once the one before it is over. Node runs `t.after` in the
 * order of the calls, so a folder would go while the daemon in it still works, which then makes it again.
 */
export function onEnd(t: TestContext, fn: () => unknown): void {
  const known = ends.get(t);
  if (known !== undefined) return void known.push(fn);
  const mine = [fn];
  ends.set(t, mine);
  t.after(async () => {
    const failed: unknown[] = [];
    for (let end = mine.pop(); end !== undefined; end = mine.pop()) {
      try {
        await end();
      } catch (e) {
        failed.push(e);
      }
    }
    if (failed.length > 0) throw failed.length === 1 ? failed[0] : new AggregateError(failed);
  });
}

/** Kills this program when the test ends, and waits until it is gone. */
export function killOnEnd(t: TestContext, p: ChildProcess): void {
  onEnd(t, async () => {
    if (p.pid === undefined || p.exitCode !== null || p.signalCode !== null) return;
    const gone = once(p, 'exit');
    p.kill('SIGKILL');
    await gone;
  });
}

/** For a folder that a program was just killed in: what that one had started itself may write for a moment more. */
export const GONE = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 } as const;
