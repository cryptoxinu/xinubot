/** What a step has come to, for whoever takes the next one. */
export type Advice = 'go' | 'other_way' | 'refuse' | 'ask_owner';

/** The same step twice without anything to see for it: another way. A third time is not even tried. */
const SAME = 2;
/** So many steps of any kind in a row that changed nothing: the owner is asked for a hand. */
const STILL = 8;

/**
 * Notices a run that does not get on in its Mac. It looks at nothing but whether the screen is another one after a step, so
 * it knows no program and no language.
 */
export class Progress {
  readonly #tries = new Map<string, number>();
  #still = 0;

  /** Before a step. */
  before(step: string): Advice {
    return (this.#tries.get(step) ?? 0) >= SAME ? 'refuse' : 'go';
  }
  /** After it. */
  after(step: string, hasChanged: boolean): Advice {
    if (hasChanged) {
      this.fresh();
      return 'go';
    }
    const tries = (this.#tries.get(step) ?? 0) + 1;
    this.#tries.set(step, tries);
    this.#still += 1;
    if (this.#still >= STILL) return 'ask_owner';
    return tries >= SAME ? 'other_way' : 'go';
  }
  /** Something has moved, or the owner had it meanwhile. */
  fresh(): void {
    this.#tries.clear();
    this.#still = 0;
  }
}
