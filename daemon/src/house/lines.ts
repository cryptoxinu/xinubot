import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';

/**
 * The lines of a channel between two programs. When the other one is killed while something it was sent lies unread, the
 * stream ends with an error. The reader of lines raises that a second time as its own, and nobody would hear it: it would
 * end this program too. That the channel has ended is told by its "close".
 */
export function linesOf(stream: Duplex, line: (text: string) => void): void {
  stream.on('error', () => undefined);
  createInterface({ input: stream, crlfDelay: Infinity })
    .on('line', line)
    .on('error', () => undefined);
}
