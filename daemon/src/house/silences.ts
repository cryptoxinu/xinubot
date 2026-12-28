import type { UpRecord } from '../host/up.ts';
import type { Clock } from '../ports.ts';
import type { Ability } from './model.ts';

/** What comes so long after a thing is back is news of that moment, and no answer to how it stands. */
const BACK_MS = 10_000;
/** The record of being up begins with the server, and the house up to a minute after it. */
const STARTS_MS = 2 * 60_000;
/** So soon after a sleep of the Mac a first word, or a loss, is of that time. */
const WAKES_MS = 10 * 60_000;
/** The record has a line every 30 seconds, so what is this much later than its last one came after the sleep. */
const LINES_MS = 60_000;

interface Silence {
  from: number;
  /** When the thing could be heard again. Null: it cannot yet, or its first word is what says so. */
  until: number | null;
  /** Keep the time of restart separate from the last word supplied by the device. */
  startedAt: number | null;
  said: Set<Ability>;
}

/**
 * Since when nobody has listened to a thing (R-482, point 3). Its first word after that says how it is and not when it
 * became so: that was at any time in between.
 */
export class Silences {
  readonly #o: { clock: Clock; up: () => Pick<UpRecord, 'known'> | null };
  readonly #open = new Map<string, Silence>();
  /** When each part last said a word of each ability, since the server has started. */
  readonly #said = new Map<string, Map<Ability, number>>();

  constructor(o: { clock: Clock; up: () => Pick<UpRecord, 'known'> | null }) {
    this.#o = o;
  }

  /** The server has just started. `silentSince`: of a thing that could not be heard before that either. */
  starts(part: string, silentSince: number | null): void {
    const from = silentSince ?? this.#o.clock.now();
    this.#open.set(part, {
      from,
      until: null,
      startedAt: silentSince === null ? from : null,
      said: new Set(),
    });
  }
  /** `from`: when it was last heard. That may be known better the second time. */
  begins(part: string, from: number): void {
    const there = this.#open.get(part);
    // It has not said a word since the one before, so that one goes on.
    if (there?.said.size === 0 && !this.#isOver(there)) {
      there.until = null;
      there.from = Math.min(there.from, from);
    } else this.#open.set(part, { from, until: null, startedAt: null, said: new Set() });
  }
  ends(part: string): void {
    const there = this.#open.get(part);
    if (there !== undefined) there.until ??= this.#o.clock.now();
  }
  forget(part: string): void {
    this.#open.delete(part);
    this.#said.delete(part);
  }

  /** A connection alone cannot vouch for a continuous state, even after BACK_MS. */
  awaitsReading(part: string, ability: Ability): boolean {
    return this.#open.get(part)?.said.has(ability) === false;
  }

  /**
   * A thing says this now. Gives since when nobody had heard it, for the first word after a silence alone. One that cannot
   * tell by itself (`tells`) says its first word when it is asked, however long it is back by then.
   */
  heard(part: string, ability: Ability, tells: boolean): number | undefined {
    const silent = this.#silentSince(part, ability, tells);
    const said = this.#said.get(part) ?? new Map<Ability, number>();
    const slept = this.#sleptSince(said.get(ability), silent);
    this.#said.set(part, said.set(ability, this.#o.clock.now()));
    return slept === undefined ? silent : Math.min(slept, silent ?? slept);
  }

  #silentSince(part: string, ability: Ability, tells: boolean): number | undefined {
    const there = this.#open.get(part);
    if (there === undefined) return undefined;
    if (there.said.has(ability)) return undefined;
    there.said.add(ability);
    if (tells && this.#isOver(there)) return undefined;
    return there.startedAt === null ? there.from : Math.min(there.from, this.#downSince(there.startedAt));
  }
  /**
   * While the Mac sleeps nobody listens, and nobody tells that either. `last`: when the thing said the same kind of word.
   * `silent`: since when it is known to be silent, which may have been noticed only after the sleep.
   */
  #sleptSince(last: number | undefined, silent: number | undefined): number | undefined {
    const away = this.#o.up()?.known?.away ?? null;
    if (away === null || last === undefined || last > away.from + LINES_MS) return undefined;
    return (silent ?? this.#o.clock.now()) - away.until <= WAKES_MS ? away.from : undefined;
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
