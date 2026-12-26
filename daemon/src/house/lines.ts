import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';

/**
 * The lines of a channel between two programs. When the other one is killed while something it was sent lies unread, the
 * stream ends with an error. The reader of lines raises that a second time as its own, and nobody would hear it: it would
 * end this program too. That the channel has ended is told by its "close".
 */
export function linesOf(stream: Duplex, line: (text: string) => void, limit?: LineLimit): void {
  stream.on('error', () => undefined);
  if (limit !== undefined) endsAt(stream, limit);
  createInterface({ input: stream, crlfDelay: Infinity })
    .on('line', line)
    .on('error', () => undefined);
}

/** For a program that is not trusted to end its lines: one without an end would fill the memory of this one. */
export interface LineLimit {
  /** Bytes. */
  most: number;
  /** One was longer. The channel is closed. */
  over: () => void;
}
function endsAt(stream: Duplex, { most, over }: LineLimit): void {
  let open = 0;
  const count = (chunk: Buffer): void => {
    const [first, last] = [chunk.indexOf(10), chunk.lastIndexOf(10)];
    const isLong = open + (first < 0 ? chunk.length : first) > most;
    open = last < 0 ? open + chunk.length : chunk.length - last - 1;
    if (!isLong) return;
    stream.off('data', count);
    stream.destroy();
    over();
  };
  stream.on('data', count);
}
