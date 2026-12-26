import type { Clock } from '../../ports.ts';
import type { Embedder } from '../types.ts';

/** Of one text of the owner so much is compared. */
export const MOST_QUESTION = 2_000;
/** The parts of one turn ask within this time. One that has no answer by then is given up, and not handed to the next. */
const HELD_MS = 1_000;

/**
 * The vector of what the owner has just said, made once for all who ask for it in the same turn: recall and the search for
 * a skill. The program answers one after the other, so a second request would keep the first one waiting.
 */
export class OneQuestion implements Embedder {
  readonly #p: { clock: Clock; embedder: () => Embedder };
  #last: { text: string; made: Promise<Int8Array[]> } | null = null;

  constructor(p: { clock: Clock; embedder: () => Embedder }) {
    this.#p = p;
  }

  get model(): number {
    return this.#p.embedder().model;
  }
  wake(): void {
    this.#p.embedder().wake();
  }

  /** The end of one who asks does not stop it, as another may be waiting. */
  embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]> {
    const [text] = texts;
    if (text === undefined || texts.length > 1) return this.#p.embedder().embed(texts, signal);
    if (this.#last?.text === text) return this.#last.made;
    const stop = new AbortController();
    const made = Promise.try(() => this.#p.embedder().embed([text], stop.signal));
    const last = { text, made };
    this.#last = last;
    const drop = (): void => {
      if (this.#last === last) this.#last = null;
    };
    made.catch(drop);
    this.#p.clock.setTimer(HELD_MS, () => {
      drop();
      stop.abort();
    });
    return made;
  }
}
