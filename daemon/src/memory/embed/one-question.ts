import type { Clock } from '../../ports.ts';
import type { Embedder } from '../types.ts';

/** Of one text of the owner so much is compared. */
export const MOST_QUESTION = 2_000;
/** As long as the parts of one turn may ask one after the other. */
const HELD_MS = 5_000;

/**
 * The vector of what the owner has just said, made once for all who ask for it in the same turn: recall and the search for
 * a skill. The program answers one after the other, so a second request would keep the first one waiting.
 */
export class OneQuestion implements Embedder {
  readonly #p: { clock: Clock; embedder: () => Embedder };
  #last: { text: string; at: number; made: Promise<Int8Array[]> } | null = null;

  constructor(p: { clock: Clock; embedder: () => Embedder }) {
    this.#p = p;
  }

  get model(): number {
    return this.#p.embedder().model;
  }
  wake(): void {
    this.#p.embedder().wake();
  }

  /** The end of one who asks does not stop it, as another may be waiting. It is one short text. */
  embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]> {
    const [text] = texts;
    if (text === undefined || texts.length > 1) return this.#p.embedder().embed(texts, signal);
    const now = this.#p.clock.elapsed();
    if (this.#last?.text === text && now - this.#last.at < HELD_MS) return this.#last.made;
    const made = Promise.try(() => this.#p.embedder().embed([text], new AbortController().signal));
    const last = { text, at: now, made };
    this.#last = last;
    made.catch(() => {
      if (this.#last === last) this.#last = null;
    });
    return made;
  }
}
