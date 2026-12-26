import type { Clock } from '../ports.ts';
import { findsOf } from '../redact/withheld.ts';
import { type Place, isNoName } from './gather.ts';
import type { Found, Kind } from './kinds.ts';
import { isOrdinary } from './ordinary.ts';
import { together } from './reader/hold.ts';
import { isInWords } from './suspect.ts';
import { bare, hasDigit, tokens } from './text.ts';

/*
 * "My hulu one is marigold", and before the reader has said what of it is the password: "did you get marigold right?".
 * The first message is held, so the second one is held where it says a word of it, and is settled after the first.
 */

/** What a message that was held turned out to say. */
export interface Known {
  words: string;
  /** Null: nobody could read it, so these words stay held. */
  is: { kind: Kind; field: string } | null;
}
/** So long the words of a message that nobody can read are known, for one that comes right after it. */
const REPEATED_MS = 5 * 60_000;
interface Open {
  space: string;
  words: ReadonlySet<string>;
  over: Promise<readonly Known[]>;
}
/** Shorter ones say nothing by themselves. */
const SHORTEST = 3;

/** The words of what is held that can be the value: its first one, each with a figure, and none of every day. */
const tellingIn = (held: string): string[] =>
  tokens(held).flatMap((t, i) => {
    const word = bare(t.text);
    const isTelling = i === 0 || hasDigit(word) || isInWords(t) || !isOrdinary(word);
    return word.length >= SHORTEST && !isNoName(t) && isTelling ? [word] : [];
  });

/** Lives in memory alone, as long as a reader is late. What the daemon left held is read in its order at the next start. */
export class Holding {
  readonly #open = new Set<Open>();
  readonly #clock: Clock;
  readonly #timers = new Set<{ cancel(): void }>();
  #isOver = false;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** From the transaction that stores a message with `held` words on, until the function that this gives is called. */
  begin(space: string, held: readonly string[]): (known: readonly Known[]) => void {
    const { promise: over, resolve } = Promise.withResolvers<readonly Known[]>();
    const own: Open = { space, words: new Set(held.flatMap(tellingIn)), over };
    this.#open.add(own);
    return (known) => {
      resolve(known);
      if (this.#isOver || known.every((k) => k.is !== null)) return void this.#open.delete(own);
      const timer = this.#clock.setTimer(REPEATED_MS, () => {
        this.#open.delete(own);
        this.#timers.delete(timer);
      });
      this.#timers.add(timer);
    };
  }
  /** At the end of the daemon. */
  stop(): void {
    this.#isOver = true;
    for (const timer of this.#timers) timer.cancel();
    this.#open.clear();
  }

  /** The places of a message that say a word of what is held now in its space. */
  repeatsIn(space: string, texts: readonly string[]): Repeats {
    const open = this.#in(space, texts);
    const words = new Set(open.flatMap((o) => [...o.words]));
    return {
      places: texts.flatMap((text, block) =>
        together(
          text,
          tokens(text)
            .filter((t) => words.has(bare(t.text)))
            .map((t) => within(text, t)),
        ).map((p) => ({ ...p, block })),
      ),
      over: async () => (await Promise.all(open.map((o) => o.over))).flat(),
      isAll: () => this.#in(space, texts).every((o) => open.includes(o)),
    };
  }

  #in(space: string, texts: readonly string[]): Open[] {
    if (this.#open.size === 0) return [];
    const said = new Set(texts.flatMap((text) => tokens(text).map((t) => bare(t.text))));
    return [...this.#open].filter((o) => o.space === space && [...o.words].some((w) => said.has(w)));
  }
}
export interface Repeats {
  places: Place[];
  /** Once all of them are settled: what they said. */
  over: () => Promise<readonly Known[]>;
  /** Whether no other one has come since. */
  isAll: () => boolean;
}

/** A word without the marks around it. */
function within(
  text: string,
  { start, end }: { start: number; end: number },
): { start: number; end: number } {
  const said = text.slice(start, end);
  const lead = /^[^\p{L}\d]*/u.exec(said)?.[0].length ?? 0;
  const trail = /[^\p{L}\d]*$/u.exec(said)?.[0].length ?? 0;
  return lead + trail >= said.length ? { start, end } : { start: start + lead, end: end - trail };
}

/** Where a text says what is known by now to be a value. */
export function knownIn(text: string, known: readonly Known[]): Found[] {
  const values = known.filter((k) => k.is !== null);
  const finds = findsOf(values.map((k, i) => ({ words: k.words, standIn: '', item: String(i) })));
  return finds(text).flatMap(({ start, end, item }): Found[] => {
    const is = values[Number(item)]?.is;
    return is === undefined || is === null ? [] : [{ start, end, ...is, by: 'reader' }];
  });
}
/** Whether words that were held as a repeat are a part of what nobody could read. */
export const isStillHeld = (words: string, known: readonly Known[]): boolean =>
  known.some((k) => k.is === null && k.words.toLowerCase().includes(words.toLowerCase()));
