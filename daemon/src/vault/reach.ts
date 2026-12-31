import { type Finds, type Swap, findsOf, isMarked, isUnique } from '../redact/withheld.ts';
import { namedAs } from './named.ts';

/**
 * How far a withdrawal goes (R-545), which the value alone decides. In the conversation where it was said a marked value
 * goes out of everything, and any other out of what was made after it was said. In the rest of the space, and before it
 * was said, an ordinary word goes only where it stands as this secret.
 */
export class Reach {
  /** Whatever was made of the words once they were said. */
  readonly all: readonly Swap[];
  readonly #here: readonly Swap[];
  readonly #there: readonly Swap[];
  readonly #since: number;
  readonly #family: ReadonlySet<string>;
  readonly #finds = new Map<readonly Swap[], Finds>();

  /**
   * `since`: from then on somebody may have repeated the words. `isInQuestion`: a device said them of which the owner has
   * still to say that it is theirs. A withdrawal cannot be undone, so it takes out only what was made of them (R-530).
   */
  constructor(
    o: { swaps: readonly Swap[]; since: number; isInQuestion?: boolean },
    family: readonly string[],
  ) {
    this.all = o.swaps.filter((s) => s.words !== '');
    const only = (isIt: (words: string) => boolean): Swap[] =>
      (o.isInQuestion === true ? [] : this.all).map((s) =>
        isIt(s.words) ? s : { ...s, where: namedAs(s.named ?? s.standIn) },
      );
    [this.#here, this.#there] = [only(isMarked), only(isUnique)];
    this.#since = o.since;
    this.#family = new Set(family);
  }

  /** Finds every place of those that can be ordinary words. Null: there is none of them. */
  get plain(): Finds | null {
    const some = this.all.filter((s) => !isUnique(s.words));
    return some.length === 0 ? null : findsOf(some);
  }
  isHere(threadId: string | null): boolean {
    return threadId !== null && this.#family.has(threadId);
  }
  /** What goes out of a conversation whenever a thing was written. */
  least(threadId: string | null): readonly Swap[] {
    return this.isHere(threadId) ? this.#here : this.#there;
  }
  at(threadId: string | null, time: number): readonly Swap[] {
    return this.isHere(threadId) && time >= this.#since ? this.all : this.least(threadId);
  }
  finds(threadId: string | null, time: number): Finds {
    const swaps = this.at(threadId, time);
    const known = this.#finds.get(swaps);
    if (known !== undefined) return known;
    const finds = findsOf(swaps);
    this.#finds.set(swaps, finds);
    return finds;
  }
}
