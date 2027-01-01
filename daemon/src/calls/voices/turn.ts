import type { Wire } from '../lines/wire.ts';
import { Resampler } from '../lines/pcm.ts';
import type { OneTurn, Spoken } from './port.ts';

/** What the services send: 24,000 samples a second. */
export const VOICE_RATE = 24_000;

/** Collects one answer from the messages of a service, whoever that is. */
export class Collects {
  readonly #sound: Uint8Array[] = [];
  readonly #down: Resampler;
  #words = '';
  more: Record<string, unknown> = {};

  constructor(rate: number, to: number) {
    this.#down = new Resampler(rate, to);
  }
  get isSpoken(): boolean {
    return this.#sound.length > 0;
  }
  sound(base64: unknown): void {
    if (typeof base64 === 'string') this.#sound.push(this.#down.take(Buffer.from(base64, 'base64')));
  }
  words(text: unknown): void {
    if (typeof text === 'string') this.#words += text;
  }
  done(): Spoken {
    return {
      words: this.#words.replace(/\s+/gu, ' ').trim(),
      sound: Buffer.concat(this.#sound),
      more: this.more,
    };
  }
}

/** The one question of a session. `begins` sends it, and `reads` gives the answer once a message brings its end. */
export function oneTurn(
  wire: Wire,
  o: { begins(text: string): void; reads(message: Record<string, unknown>): Spoken | null },
  read: (text: string) => Record<string, unknown>,
): OneTurn {
  const { promise, resolve, reject } = Promise.withResolvers<Spoken>();
  // Nobody may be waiting for it yet, or any more.
  promise.catch(() => undefined);
  wire.onMessage((text) => {
    try {
      const spoken = o.reads(read(text));
      if (spoken !== null) resolve(spoken);
    } catch (e) {
      reject(e instanceof Error ? e : new Error('the voice failed'));
    }
  });
  wire.onClose(() => reject(new Error('the voice closed the connection')));
  return {
    async ask(text, signal) {
      const stop = (): void => {
        reject(new Error('it was stopped'));
        wire.close();
      };
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
      try {
        o.begins(text);
        return await promise;
      } finally {
        signal.removeEventListener('abort', stop);
        wire.close();
      }
    },
    close: () => wire.close(),
  };
}

/** Until the service says that it is ready. */
export function ready(wire: Wire, is: (message: string) => boolean, signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  wire.onMessage((text) => {
    try {
      if (is(text)) resolve();
    } catch (e) {
      reject(e instanceof Error ? e : new Error('the voice refused'));
    }
  });
  wire.onClose(() => reject(new Error('the voice closed the connection')));
  signal.addEventListener('abort', () => reject(new Error('it was stopped')), { once: true });
  return promise;
}
