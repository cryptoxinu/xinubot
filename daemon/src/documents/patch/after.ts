import { type ArrangePlan, areaAfter } from '../arrange.ts';
import { needsApp } from '../limits.ts';
import { endsOf, inOrder, joined } from './follow.ts';
import { type Area, type Names, Unbounded, rewritten } from './references.ts';

export const MOVES = 'would move or go';
type Found = NonNullable<ReturnType<typeof endsOf>>;

/** What the references of a workbook say once the rows of a table are gone or stand elsewhere. */
export class After {
  readonly #plan: ArrangePlan;
  readonly #sheet: number;
  readonly #known: Names;
  readonly #rows: ReadonlyMap<number, number>;
  constructor(plan: ArrangePlan, sheet: number, known: Names) {
    [this.#plan, this.#sheet, this.#known] = [plan, sheet, known];
    this.#rows = new Map(plan.order.map((row, i) => [row, plan.first + i]));
  }

  /** The new number of a row of our sheet. Of one that goes, its old one. */
  row(row: number): number {
    const { last, gone } = this.#plan;
    return row > last ? row - gone.length : (this.#rows.get(row) ?? row);
  }

  /** `what`: names the formula for whoever has to look at it. */
  #each(text: string, sheet: number, what: string, write: (found: Found, cells: string) => string): string {
    try {
      return rewritten(text, sheet, this.#known, (cells, sheets) => {
        if (sheets === 'outside' || !sheets.includes(this.#sheet)) return cells;
        const found = endsOf(cells);
        const next = found === null ? cells : write(found, cells);
        if (next !== cells && sheets.length > 1)
          throw needsApp(`${what} reads the same cells of several sheets, and rows go on only one of them`);
        return next;
      });
    } catch (e) {
      if (!(e instanceof Unbounded)) throw e;
      throw needsApp(`nobody can say which cells ${what} reads`);
    }
  }
  #mapped({ ends, reach }: Found, what: string): string {
    const rows = areaAfter(this.#plan, reach);
    if (rows === null) throw needsApp(`${what} speaks of some of the rows that ${MOVES}, and not of all`);
    return joined(ends, inOrder(ends, rows));
  }
  #isAmong({ top, bottom }: { top: number; bottom: number }): boolean {
    return top <= this.#plan.last && bottom >= this.#plan.first;
  }

  /** The formula of a cell. `row`: where that stands, when it is one of the rows of data; they keep to their own row. */
  cell(text: string, sheet: number, row: number | null, what: string): string {
    return this.#each(text, sheet, what, (found) => {
      const { ends, reach } = found;
      if (row === null || !this.#isAmong(reach)) return this.#mapped(found, what);
      if (reach.top === row && reach.bottom === row && ends.every((e) => e.mark === ''))
        return joined(
          ends,
          ends.map(() => this.row(row)),
        );
      if (!reach.isFixed) throw needsApp(`the formula ${what} reads other rows that ${MOVES}`);
      return this.#mapped(found, `the formula ${what}`);
    });
  }

  /** A name, or the formula of a whole column. `first`: the row for which that is written. */
  fixed(text: string, sheet: number, what: string, first?: number): string {
    return this.#each(text, sheet, what, (found, cells) => {
      const { ends, reach } = found;
      if (reach.isFixed) return this.#mapped(found, what);
      if (first !== undefined && ends.every((e) => e.mark === '' && e.row === first)) return cells;
      const isLeft = !this.#isAmong(reach) && this.#mapped(found, what) === cells;
      if (!isLeft)
        throw needsApp(`${what} names its cells by how far away they are, and some of them ${MOVES}`);
      return cells;
    });
  }

  /** The formula of a format or of a rule for values: it is written for the first cell and holds for all of them. */
  rule(text: string, sheet: number, areas: readonly Area[], what: string): string {
    const { first, last, gone } = this.#plan;
    const isHere = sheet === this.#sheet;
    const top = Math.min(...areas.map((a) => a.top));
    const height = Math.max(...areas.map((a) => a.bottom)) - top;
    const by = isHere ? this.#up(top) : 0;
    return this.#each(text, sheet, what, (found, cells) => {
      const { ends, reach } = found;
      if (ends.every((e) => e.mark === '$')) return this.#mapped(found, what);
      const isOwn = isHere && ends.every((e) => e.mark === '' && e.row === top);
      const isWhole = !isHere || areas.every((a) => this.#up(a.top) === by);
      const reaches = reach.bottom + height;
      if (isOwn || (isWhole && reach.top > last && by === -gone.length))
        return joined(
          ends,
          ends.map((e) => e.row + by),
        );
      if (isWhole && reaches < first && by === 0) return cells;
      throw needsApp(`${what} looks at other rows that ${MOVES}`);
    });
  }
  /** How far a place that is none of the rows of data goes up. */
  #up(row: number): number {
    return row > this.#plan.last ? -this.#plan.gone.length : 0;
  }
}
