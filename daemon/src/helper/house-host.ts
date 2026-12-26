import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { NetworkSeen } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { serveAt } from '../gateway/link.ts';
import type { Channel, HostSide, Seen } from '../house/ports.ts';
import type { Logger } from '../log.ts';
import type { HelperClient } from './client.ts';

/** Beside the lock of the data folder, and there only while a program is on its way. */
export const HOUSE = 'house.sock';

/**
 * Xinu Host's part in the house (R-462). A program in Node cannot be handed an open socket over its channel, so the way
 * goes round: the daemon listens at a socket of its own for this one start, Xinu Host connects there, says the word that it
 * was given, and starts `xinu-house` with that connection as its channel. From then on Xinu Host is no longer in between.
 */
export function houseHost(o: {
  client: Pick<HelperClient, 'call' | 'handle'>;
  /** The folder `run` of the data. */
  run: string;
  log: () => Logger;
}): HostSide {
  const { client, log } = o;
  let tell: (m: Seen) => void = () => undefined;
  /** What came last, also before anybody listened: Xinu Host takes it for heard and does not say it twice. */
  let last: Seen | undefined;
  /** Gives up the start that is under way. */
  let giveUp: () => void = () => undefined;
  let running: Duplex | null = null;
  client.handle('daemon.network_moved', (seen) => {
    last = seenIn(seen);
    tell(last);
    return { ok: true };
  });

  return {
    async mark() {
      try {
        return seenIn(await client.call('system.network_mark', {}));
      } catch (e) {
        // Xinu Host tells of the network by itself as well, so nothing waits for the next question.
        log().error('house.mark', e);
        return 'unknown';
      }
    },
    onMark(fn) {
      tell = fn;
      if (last !== undefined) fn(last);
    },
    async start(mark): Promise<Channel> {
      const word = randomBytes(32).toString('base64url');
      const came = Promise.withResolvers<Duplex>();
      // It may be given up before anybody waits for it.
      came.promise.catch(() => undefined);
      giveUp = () => came.reject(new XinuError('house_away', 'the start of the house was given up'));
      const callers = new Set<Duplex>();
      const door = await serveAt(
        join(o.run, HOUSE),
        (c) => {
          callers.add(c);
          hear(c, word, () => came.resolve(c));
        },
        (e) => came.reject(e),
      );
      const stream = await Promise.all([came.promise, client.call('house.start', { word, mark })])
        .then(([c]) => {
          callers.delete(c);
          return c;
        })
        .finally(() => {
          door.close();
          // Whoever came and was not the one, and the one too when its program did not start.
          for (const c of callers) c.destroy();
        });
      running = stream;
      const ended = new Promise<void>((resolve) => stream.once('close', resolve));
      if (stream.destroyed) throw new XinuError('house_away', 'the program of the house ended at once');
      return { stream, onEnd: (fn) => void ended.then(fn) };
    },
    async stop() {
      giveUp();
      running?.destroy();
      running = null;
      await client.call('house.stop', {});
    },
  };
}

const seenIn = ({ mark, unknown }: NetworkSeen): Seen => (unknown === true ? 'unknown' : (mark ?? null));

/** The first line of a connection. Without the word it is none of ours. What comes after the word is left for the reader. */
function hear(c: Duplex, word: string, isOurs: () => void): void {
  let text: Buffer = Buffer.alloc(0);
  // The other end is gone, so this one goes too.
  c.once('end', () => c.destroy());
  c.on('error', () => undefined);
  const read = (chunk: Buffer): void => {
    text = Buffer.concat([text, chunk]);
    const end = text.indexOf(10);
    if (end < 0 && text.length <= word.length) return;
    c.off('data', read);
    if (end < 0 || text.subarray(0, end).toString('latin1') !== word) {
      c.destroy();
      return;
    }
    c.pause();
    if (text.length > end + 1) c.unshift(text.subarray(end + 1));
    isOurs();
  };
  c.on('data', read);
}
