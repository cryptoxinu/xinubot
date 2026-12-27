import assert from 'node:assert/strict';
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises';
import type { FakeRequest } from './fake-x/index.ts';
import { type XDesk, isPosting, postings } from './x-desk.ts';

/** Long enough for a daemon that would send it once more. */
export const quiet = async (x: XDesk, n: number): Promise<void> => {
  await wait(3_000);
  assert.equal(postings(x.x), n, 'it was sent once more');
};

/** A daemon that is never killed ends its own test, and not the whole run. */
export const BOUND = { timeout: 150_000 };

export interface Kill {
  name: string;
  /** Ends the daemon at a point of its own, for the so-manieth send. */
  fault?: string;
  /** Ends it while X has the request: before X has done anything, or after. */
  at?: 'before' | 'after';
}
export const KILLS: Kill[] = [
  { name: 'before the claim is written', fault: 'after_dispatch_commit' },
  { name: 'when X has the request and has done nothing', at: 'before' },
  { name: 'when X has posted it and not answered', at: 'after' },
  { name: 'when X has answered and nothing is written of it', fault: 'after_effect_call' },
];

/** Starts the daemon as a program that ends at this point of the `n`th post, and gives when it has. */
export async function killsAt(x: XDesk, k: Kill, n = 1): Promise<{ ended: Promise<unknown> }> {
  const running = await x.process(k.fault === undefined ? {} : { XINU_FAULT: `${k.fault}:${n}` });
  let seen = 0;
  const isIt = (r: FakeRequest): boolean => isPosting(r) && ++seen === n;
  const kill = async (): Promise<void> => {
    running.child.kill('SIGKILL');
    await running.ended;
  };
  if (k.at === 'before') x.x.troubles.push({ on: isIt, does: { status: 200 } });
  if (k.at === 'after') x.x.troubles.push({ on: isIt, does: 'lost' });
  let asked = 0;
  if (k.at !== undefined)
    x.x.before = async (r) => {
      if (isPosting(r) && ++asked === n) await kill();
    };
  // By the next turn X has done what it does with the request that it holds.
  return { ended: running.ended.then(() => nextTurn()) };
}
