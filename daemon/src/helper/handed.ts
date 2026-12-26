import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { XinuError } from '../errors.ts';
import { serveAt } from '../gateway/link.ts';
import type { Channel } from '../house/ports.ts';

/**
 * One program that Xinu Host starts for the daemon, at a time. A program in Node cannot be handed an open socket over its
 * channel, so the way goes round: the daemon listens at a socket of its own for this one start, Xinu Host connects there,
 * says the word that it was given, and starts the program with that connection as its channel. From then on Xinu Host is no
 * longer in between.
 */
export class Handed {
  readonly #door: string;
  readonly #what: string;
  /** Gives up the start that is under way. */
  #giveUp: () => void = () => undefined;
  #running: Duplex | null = null;

  /** `door` is a name in the folder `run` of the data. It is there only while a program is on its way. */
  constructor(o: { run: string; door: string; what: string }) {
    [this.#door, this.#what] = [join(o.run, o.door), o.what];
  }

  async start(call: (word: string) => Promise<unknown>): Promise<Channel> {
    const word = randomBytes(32).toString('base64url');
    const came = Promise.withResolvers<Duplex>();
    const over = Promise.withResolvers<never>();
    // Either may fail before anybody waits for it.
    for (const p of [came.promise, over.promise]) p.catch(() => undefined);
    let givenUp = false;
    this.#giveUp = () => {
      givenUp = true;
      over.reject(this.#away('was given up on its way'));
    };
    const callers = new Set<Duplex>();
    const door = await serveAt(
      this.#door,
      (c) => {
        callers.add(c);
        hear(c, word, () => came.resolve(c));
      },
      (e) => came.reject(e),
    );
    let stream: Duplex;
    try {
      // Given up while the door was opened: then nobody is asked to start it.
      if (givenUp) await over.promise;
      [stream] = await Promise.race([over.promise, Promise.all([came.promise, call(word)])]);
      callers.delete(stream);
    } finally {
      door.close();
      // Whoever came and was not the one, and the one too when its program did not start.
      for (const c of callers) c.destroy();
    }
    this.#running = stream;
    const ended = new Promise<void>((resolve) => stream.once('close', resolve));
    if (stream.destroyed) throw this.#away('ended at once');
    return { stream, onEnd: (fn) => void ended.then(fn) };
  }
  /** Lets go of it. Xinu Host is asked to end it by whoever calls this. */
  leave(): void {
    this.#giveUp();
    this.#running?.destroy();
    this.#running = null;
  }
  #away(how: string): XinuError {
    return new XinuError('house_away', `${this.#what} ${how}`);
  }
}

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
