/** Lines beside an answer. What stands behind them is counted. */
const MOST = 12;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const LISTED = 5;
/** The first of a list, and how many more there are. */
export const listed = (texts: readonly string[], most = LISTED): string =>
  texts.length <= most
    ? texts.join(', ')
    : `${texts.slice(0, most).join(', ')} and ${texts.length - most} more`;

/**
 * What an answer says beside its figures, and the one place that says whether it is exact. Every operation asks here.
 * `exact` holds only when each row and each cell that went into the answer was understood: whatever was left out,
 * guessed or not understood is a doubt, and each doubt is one short line with a count.
 */
export class Telling {
  readonly #doubts = new Set<string>();
  readonly #notes = new Set<string>();

  /** Something was left out, guessed or not understood. */
  doubt(line: string): void {
    this.#doubts.add(line);
  }
  /** Known for sure, and good to know. */
  note(line: string): void {
    this.#notes.add(line);
  }
  add(more: { readonly doubts: readonly string[]; notes: readonly string[] }): void {
    for (const d of more.doubts) this.doubt(d);
    for (const n of more.notes) this.note(n);
  }
  get count(): number {
    return this.#doubts.size + this.#notes.size;
  }
  get isExact(): boolean {
    return this.#doubts.size === 0;
  }
  /** Doubts first. A list that is cut says so. `fits`: takes a line, or has no room for it. */
  lines(most = MOST, fits: (line: string) => boolean = () => true): string[] {
    const all = [...this.#doubts, ...this.#notes];
    const kept: string[] = [];
    for (const line of all) {
      if (kept.length === most || !fits(line)) break;
      kept.push(line);
    }
    const left = all.length - kept.length;
    return left === 0 ? kept : [...kept, `${plural(left, 'more note')} did not fit.`];
  }
}
