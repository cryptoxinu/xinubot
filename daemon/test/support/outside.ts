import { createHook } from 'node:async_hooks';
import { stat } from 'node:fs/promises';

/** Longer than a slow disk of a busy computer takes, and short enough to tell which test hangs. */
const LONGEST_MS = 30_000;

/**
 * The requests to the file system that have begun and not ended, as Node itself tells it. It has three kinds, and one read
 * can use all of them; the last is the closing of its file. Keys are not seen here: a signature that is made at once is a
 * request too, and its end is told only when its memory is freed.
 */
const KINDS = new Set(['FSREQCALLBACK', 'FSREQPROMISE', 'FILEHANDLECLOSEREQ']);
const reading = new Set<number>();
let own = false;
createHook({
  trackPromises: false,
  init: (id, type) => void (!own && KINDS.has(type) && reading.add(id)),
  after: (id) => void reading.delete(id),
  destroy: (id) => void reading.delete(id),
}).enable();

/** Goes once through the threads that read files, so that a turn is not over before they had one too. It holds nobody up. */
function throughThreads(): Promise<unknown> {
  own = true;
  try {
    return stat('/');
  } finally {
    own = false;
  }
}

/**
 * Lets everything run that waits for nothing but its turn: until so many turns in a row had no file to read or write.
 * Turns alone say nothing about a file, as a busy computer passes hundreds of them while its disk works.
 */
export async function quiet(turns: number, threads = false): Promise<void> {
  const began = performance.now();
  for (let n = 0; n < turns;) {
    if (threads) await throughThreads();
    await new Promise((resolve) => setImmediate(resolve));
    n = reading.size > 0 ? 0 : n + 1;
    if (performance.now() - began > LONGEST_MS) throw new Error('a file was read for 30 seconds');
  }
}
