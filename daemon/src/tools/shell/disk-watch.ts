import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pause } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import type { Proc } from './members.ts';

/** How long folders go uncounted while nothing in the job works, for the case that a look has missed something. */
const REST_MS = 60_000;
/** How many times as long as a count took it rests after it. 100,000 files take a second, and two of the processor. */
const RESTS = 4;
/** How many files are asked for their size at once. */
const AT_ONCE = 64;

/** What the processes of a job have done so far. As long as it is the same, none of them has written. */
export const workOf = (members: readonly Proc[]): string =>
  members.map((p) => `${p.pid} ${p.started} ${Math.floor(p.cpu)}`).join('\n');

/**
 * Calls `over` once the folders have grown by more than `mostBytes`. Many files take long to count, so it rests a few
 * times as long as it has counted, and it counts only after the job has worked: a server that waits for its next call
 * costs nothing.
 */
export async function watchDisk(
  o: { clock: Clock; mostBytes: number; lookMs: number; size: () => Promise<number>; work: () => string },
  over: () => void,
  signal: AbortSignal,
): Promise<void> {
  const { clock } = o;
  let counted: { work: string; at: number } | null = null;
  while (!signal.aborted) {
    const [began, work] = [clock.now(), o.work()];
    // Taken before the count, so that what is written meanwhile shows in the next one.
    if (counted === null || work !== counted.work || began - counted.at >= REST_MS) {
      counted = { work, at: began };
      if ((await o.size()) > o.mostBytes) over();
    }
    await pause(clock, Math.max(o.lookMs, RESTS * (clock.now() - began)), signal);
  }
}

/**
 * The bytes in these folders, as far as it came until the signal. What cannot be looked at counts nothing.
 * `until`: only files that were there before.
 */
export async function sizeOf(
  folders: readonly string[],
  signal: AbortSignal,
  until = Infinity,
): Promise<number> {
  let sum = 0;
  const left = [...folders];
  for (let folder = left.pop(); folder !== undefined; folder = left.pop()) {
    const files: string[] = [];
    for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) left.push(join(folder, e.name));
      else if (e.isFile()) files.push(join(folder, e.name));
    }
    for (let at = 0; at < files.length; at += AT_ONCE) {
      if (signal.aborted) return sum;
      const sizes = files.slice(at, at + AT_ONCE).map((file) =>
        stat(file).then(
          (s) => (s.birthtimeMs < until ? s.blocks * 512 : 0),
          () => 0,
        ),
      );
      for (const bytes of await Promise.all(sizes)) sum += bytes;
    }
    if (signal.aborted) return sum;
  }
  return sum;
}
