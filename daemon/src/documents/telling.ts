/** Lines beside an answer. What stands behind them is counted. */
const MOST = 12;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const LISTED = 5;
/** The first of a list, and how many more there are. */
export const listed = (texts: readonly string[], most = LISTED): string =>
  texts.length <= most
    ? texts.join(', ')
    : `${texts.slice(0, most).join(', ')} and ${texts.length - most} more`;

/** What can be shown of an answer, each with the words for one of which nobody has shown it. */
const CLAIMS = {
  file: 'how the file itself was read, as its letters and the mark between its fields',
  rows: 'that every row was used, kept out by the question or named as left out',
  totals: 'that no row of it is the sum of others',
  unit: 'that its rows count in one unit and one currency',
  compared: 'that conditions, groups and order compare like with like',
  read: 'that the cells can be read in one way only',
  cells: 'that every cell of it has a sure value',
} as const;
export type Claim = keyof typeof CLAIMS;
/** What an answer about a table has to show. */
export const OF_TABLES = Object.keys(CLAIMS) as Claim[];
/** The same for a text: no part of the file was left out, and the part that was asked for was looked at to its end. */
export const OF_TEXTS: readonly Claim[] = ['file', 'cells'];

/**
 * What an answer says beside its figures, and the one place that says whether it is exact. `exact` is earned: every
 * claim that the answer needs was looked at (`settle`) and nothing was found against it. A claim that nobody looked at
 * is a doubt of its own, so an operation or a reader that forgets one never calls its answer exact.
 *
 * A doubt is one short line about something that can change this very answer. What is known for sure, or changes
 * nothing here, is a note.
 */
export class Telling {
  readonly #open: Set<Claim>;
  readonly #doubts = new Set<string>();
  readonly #notes = new Set<string>();

  constructor(needs: readonly Claim[]) {
    this.#open = new Set(needs);
  }

  /** A claim was looked at. Each line says what speaks against it; without a line it is shown. */
  settle(claim: Claim, doubts: Iterable<string> = []): void {
    this.#open.delete(claim);
    for (const line of doubts) this.#doubts.add(line);
  }
  /** Known for sure, and good to know. */
  note(...lines: readonly string[]): void {
    for (const line of lines) this.#notes.add(line);
  }
  get count(): number {
    return this.#all().length;
  }
  get isExact(): boolean {
    return this.#open.size === 0 && this.#doubts.size === 0;
  }
  #all(): string[] {
    const open = [...this.#open].map((c) => `1 thing was not looked at: ${CLAIMS[c]}.`);
    return [...open, ...this.#doubts, ...this.#notes];
  }
  /** Doubts first. A list that is cut says so. `fits`: takes a line, or has no room for it. */
  lines(most = MOST, fits: (line: string) => boolean = () => true): string[] {
    const all = this.#all();
    const kept: string[] = [];
    for (const line of all) {
      if (kept.length === most || !fits(line)) break;
      kept.push(line);
    }
    const left = all.length - kept.length;
    return left === 0 ? kept : [...kept, `${plural(left, 'more note')} did not fit.`];
  }
}
