import type { UpRecord } from '../host/up.ts';
import type { Clock } from '../ports.ts';
import type { Ability } from './model.ts';

/** What comes so long after a thing is back is news of that moment, and no answer to how it stands. */
const BACK_MS = 10_000;
/** The record of being up begins with the server, and the house up to a minute after it. */
const STARTS_MS = 2 * 60_000;

interface Silence {
  from: number;
  /** When the thing could be heard again. Null: it cannot yet, or its first word is what says so. */
  until: number | null;
  /** It began before the server did, so the record of being up says since when. */
  isOfStart: boolean;
  said: Set<Ability>;
}

/**
 * Since when nobody has listened to a thing (R-482, point 3). Its first word after that says how it is and not when it
 * became so: that was at any time in between.
 */
export class Silences {
  readonly #o: { clock: Clock; up: () => Pick<UpRecord, 'known'> | null };
  readonly #open = new Map<string, Silence>();

  constructor(o: { clock: Clock; up: () => Pick<UpRecord, 'known'> | null }) {
    this.#o = o;
  }

  /** The server has just started. `silentSince`: of a thing that could not be heard before that either. */
  starts(part: string, silentSince: number | null): void {
    const from = silentSince ?? this.#o.clock.now();
    this.#open.set(part, { from, until: null, isOfStart: true, said: new Set() });
  }
  begins(part: string, from: number): void {
    const there = this.#open.get(part);
    // It has not said a word since the one before, so that one goes on.
    if (there?.said.size === 0 && !this.#isOver(there)) there.until = null;
    else this.#open.set(part, { from, until: null, isOfStart: false, said: new Set() });
  }
  ends(part: string): void {
    const there = this.#open.get(part);
    if (there !== undefined) there.until ??= this.#o.clock.now();
  }
  forget = (part: string): void => void this.#open.delete(part);

  /**
   * A thing says this now. Gives since when nobody had heard it, for the first word after a silence alone. One that cannot
   * tell by itself (`tells`) says its first word when it is asked, however long it is back by then.
   */
  heard(part: string, ability: Ability, tells: boolean): number | undefined {
    const there = this.#open.get(part);
    if (there === undefined) return undefined;
    if (tells && this.#isOver(there)) {
      this.#open.delete(part);
      return undefined;
    }
    if (there.said.has(ability)) return undefined;
    there.said.add(ability);
    return there.isOfStart ? Math.min(there.from, this.#downSince(there.from)) : there.from;
  }

  readonly #isOver = ({ until }: Silence): boolean => until !== null && this.#o.clock.now() - until > BACK_MS;
  /** Since when the server was down before it started. Without a line of before that nobody can say it: for ever. */
  #downSince(start: number): number {
    const known = this.#o.up()?.known ?? null;
    if (known === null) return 0;
    const { since, away } = known;
    if (away !== null && away.until >= start - STARTS_MS) return away.from;
    return since >= start - STARTS_MS ? 0 : start;
  }
}
