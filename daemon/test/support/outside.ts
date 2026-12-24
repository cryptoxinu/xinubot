import { createHook } from 'node:async_hooks';

/** Longer than a slow disk of a busy computer takes, and short enough to tell which test hangs. */
const LONGEST_MS = 30_000;

/**
 * The requests to the file system that have no answer yet. Node has two kinds, and `node:fs/promises` uses both. Keys are
 * not seen here: a signature that is made at once is a request too, and its end is told only when its memory is freed.
 */
const reading = new Set<number>();
createHook({
  trackPromises: false,
  init: (id, type) => void (type.startsWith('FSREQ') && reading.add(id)),
  after: (id) => void reading.delete(id),
  destroy: (id) => void reading.delete(id),
}).enable();

/**
 * Lets everything run that waits for nothing but its turn: until so many turns in a row had no file to read or write.
 * Turns alone say nothing about a file, as a busy computer passes hundreds of them while its disk works.
 */
export async function quiet(turns: number, each?: () => Promise<unknown>): Promise<void> {
  const began = performance.now();
  for (let n = 0; n < turns;) {
    await each?.();
    await new Promise((resolve) => setImmediate(resolve));
    n = reading.size > 0 ? 0 : n + 1;
    if (performance.now() - began > LONGEST_MS) throw new Error('a file was read for 30 seconds');
  }
}
