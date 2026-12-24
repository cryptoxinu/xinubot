import { watchFaults } from '../../src/engine/fault.ts';
import { rest } from './engine-start.ts';

type Work = () => unknown;
type Result = PromiseSettledResult<unknown>;

export const settled = async (work: Work): Promise<Result> => {
  try {
    return { status: 'fulfilled', value: await work() };
  } catch (reason) {
    return { status: 'rejected', reason };
  }
};

/**
 * Holds `a` when it comes to `point`, lets `b` go as far as it can without `a`, and lets `a` go on. The other order is
 * the same call with a point on the other side of the commit. The answer of a `b` that waits for the clock is null.
 */
export async function race(point: string, a: Work, b: Work): Promise<[Result, Result | null]> {
  const met: { second?: Promise<Result>; held?: Promise<void> } = {};
  watchFaults((p) => {
    if (p !== point || met.second !== undefined) return;
    met.second = settled(b);
    met.held = Promise.race([met.second.then(() => rest()), rest(60)]);
    return met.held;
  });
  try {
    const first = await settled(a);
    await met.held;
    await rest();
    if (met.second === undefined) throw new Error(`nothing came to the point ${point}`);
    return [first, await Promise.race([met.second, rest().then(() => null)])];
  } finally {
    watchFaults(null);
  }
}

/** `a` comes to `point`, and there the daemon is killed. Answers when the new one has started, however long that takes. */
export async function crashAt(point: string, a: Work, crash: () => Promise<void>): Promise<void> {
  const met: { restart?: Promise<void> } = {};
  await race(point, a, () => (met.restart = crash()));
  await met.restart;
}

/** Calls `fn` once, at the first time that something comes to `point`. */
export function at(point: string, fn: Work): void {
  watchFaults((p) => {
    if (p !== point) return;
    watchFaults(null);
    fn();
  });
}

/** The error code of a call that was refused, or null. */
export const reasonOf = (r: Result | null): string | null =>
  r?.status !== 'rejected' ? null : String((r.reason as { code?: unknown }).code ?? r.reason);
