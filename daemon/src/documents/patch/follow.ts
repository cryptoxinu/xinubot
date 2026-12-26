import { type Reach, type RowsPlan, isBetween, reachAfter, rowAfter, whyMoved } from '../append.ts';
import { needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import {
  type Area,
  type Formula,
  MAX_COLUMN,
  MAX_ROW,
  type Names,
  Unbounded,
  columnNumber,
  rewritten,
} from './references.ts';

/** One end of a reference as it is written: `$B9`, `B`, `$9`. */
interface End {
  /** All that stands before the row. */
  before: string;
  mark: string;
  row: number;
  column: number;
}
function endOf(text: string): End | null {
  const m = /^(\$?[A-Za-z]{1,3})?(\$?)(\d{1,7})$/.exec(text);
  if (m === null) return null;
  const [, before = '', mark = '', digits = ''] = m;
  return {
    ...{ before, mark, row: Number(digits) },
    column: before === '' ? 0 : columnNumber(before.replace('$', '')),
  };
}
/** The ends of a reference with rows. Null for whole columns, which hold every row already. */
export function endsOf(cells: string): { ends: End[]; reach: Reach } | null {
  const ends = cells.split(':').flatMap((x) => endOf(x) ?? []);
  const [a, b = a] = ends;
  if (a === undefined || b === undefined) return null;
  return {
    ends,
    reach: {
      ...{ top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row) },
      left: Math.min(a.column, b.column) || 1,
      right: Math.max(a.column, b.column) || MAX_COLUMN,
      ...{ isRange: ends.length > 1, isFixed: a.mark === '$' && b.mark === '$' },
    },
  };
}
export const joined = (ends: readonly End[], rows: readonly number[]): string =>
  ends.map((e, i) => `${e.before}${e.mark}${rows[i] ?? e.row}`).join(':');

/** The rows of both ends in the order in which they are written. */
export const inOrder = ([a, b = a]: readonly End[], [top, bottom]: readonly [number, number]): number[] =>
  (a?.row ?? 0) <= (b?.row ?? 0) ? [top, bottom] : [bottom, top];

/** The text of a formula for a cell that stands some cells further, as an app fills it down. */
export function filled(text: string, sheet: number, known: Names, down: number, along: number): string {
  if (down === 0 && along === 0) return text;
  return rewritten(text, sheet, known, (cells) => {
    const parts = cells.split(':').map((end) => {
      const m = /^(\$?)([A-Za-z]*)(\$?)(\d*)$/.exec(end);
      const [, first = '', letters = '', second = '', digits = ''] = m ?? [];
      const mark = letters === '' ? first : second;
      const column = letters === '' ? 1 : columnNumber(letters) + (first === '$' ? 0 : along);
      const row = digits === '' ? 1 : Number(digits) + (mark === '$' ? 0 : down);
      if (column < 1 || column > MAX_COLUMN || row < 1 || row > MAX_ROW) return null;
      const name = letters === '' ? '' : `${first}${first === '$' ? letters : letterOf(column)}`;
      return `${name}${digits === '' ? '' : `${mark}${row}`}`;
    });
    return parts.includes(null) ? '#REF!' : parts.join(':');
  });
}

/** What the references of a workbook read once the new rows stand on their sheet. */
export class Follow {
  readonly #plan: RowsPlan;
  readonly #sheet: number;
  readonly #known: Names;
  constructor(plan: RowsPlan, sheet: number, known: Names) {
    this.#plan = plan;
    this.#sheet = sheet;
    this.#known = known;
  }

  /** `what`: names the formula for whoever has to look at it. */
  #each(text: string, sheet: number, what: string, write: (cells: string) => string): string {
    try {
      return rewritten(text, sheet, this.#known, (cells, sheets) => {
        if (sheets === 'outside' || !sheets.includes(this.#sheet)) return cells;
        const next = write(cells);
        if (next !== cells && sheets.length > 1)
          throw needsApp(
            `${what} reads the same cells of several sheets, and rows are added on only one of them`,
          );
        return next;
      });
    } catch (e) {
      if (!(e instanceof Unbounded)) throw e;
      if (!this.#plan.isMoved) return text;
      throw needsApp(
        `${whyMoved(this.#plan)}, so cells would go down, and ${what} is a formula of which nobody can say here whether it would still read the right ones`,
      );
    }
  }
  #here(sheet: number, row: number, column: number): { row: number; column: number } | null {
    return sheet === this.#sheet ? { row, column } : null;
  }

  /** The formula of a cell, or a reference that no cell holds. */
  cell(text: string, at: { sheet: number; row: number; column: number } | null, what: string): string {
    const from = at === null ? null : this.#here(at.sheet, at.row, at.column);
    return this.#each(text, at?.sheet ?? this.#sheet, what, (cells) => {
      const found = endsOf(cells);
      if (found === null) return cells;
      return joined(found.ends, inOrder(found.ends, reachAfter(this.#plan, found.reach, from)));
    });
  }
  /**
   * Whether new rows come in between a cell of the table and one that it reads by how far away that is, as a balance
   * reads the one above it.
   */
  isParted(text: string, at: { sheet: number; row: number; column: number }): boolean {
    const { first, end, last, left, right } = this.#plan;
    const isOurs = at.sheet === this.#sheet && at.row >= first && at.row <= end;
    if (!isBetween(this.#plan) || !isOurs || at.column < left || at.column > right) return false;
    let isAny = false;
    this.#each(text, at.sheet, 'a formula in the table', (cells) => {
      const ends = endsOf(cells)?.ends ?? [];
      isAny ||= ends.some((e) => this.#isNear(e) && e.row > last !== at.row > last);
      return cells;
    });
    return isAny;
  }
  #isNear({ mark, row }: End): boolean {
    return mark === '' && row >= this.#plan.first && row <= this.#plan.end;
  }
  /** The formula of such a cell: it reads as many rows away as before, and so the new ones. */
  apart(text: string, at: { sheet: number; row: number }, what: string): string {
    const by = rowAfter(this.#plan, at.row) - at.row;
    return this.#each(text, at.sheet, what, (cells) => {
      const ends = endsOf(cells)?.ends;
      if (ends === undefined) return cells;
      const rows = ends.map((e) => (this.#isNear(e) ? e.row + by : rowAfter(this.#plan, e.row)));
      return joined(ends, rows);
    });
  }
  /** A name, or the formula of a whole column. What moves with the cell that uses it has no place of its own. */
  fixed(text: string, sheet: number, what: string): string {
    return this.#each(text, sheet, what, (cells) => {
      const found = endsOf(cells);
      if (found === null) return cells;
      const next = joined(found.ends, inOrder(found.ends, reachAfter(this.#plan, found.reach, null)));
      if (next === cells || found.reach.isFixed) return next;
      if (!this.#plan.isMoved) return cells;
      throw needsApp(`${whyMoved(this.#plan)}, and ${what} reads cells that would go down with it in part`);
    });
  }
  /** The formula of a format or of a rule for values: it is written for the first cell and holds for all of them. */
  rule(text: string, sheet: number, areas: readonly Area[], what: string): string {
    const plan = this.#plan;
    const isHere = sheet === this.#sheet;
    if (!isHere) return this.fixed(text, sheet, what);
    const first = Math.min(...areas.map((a) => a.top));
    const by = rowAfter(plan, first) - first;
    return this.#each(text, sheet, what, (cells) => {
      const found = endsOf(cells);
      if (found === null) return cells;
      const { ends, reach } = found;
      const fixed = inOrder(
        ends,
        reachAfter(plan, { ...reach, isRange: reach.isRange && reach.isFixed }, null),
      );
      const rows = ends.map((e, i) => {
        if (e.mark === '$') return fixed[i] ?? e.row;
        if (plan.isMoved && isTorn(areas, e.row - first, plan.last))
          throw needsApp(`${whyMoved(plan)}, and ${what} reads cells that would go down with it in part`);
        return e.row + by;
      });
      return joined(ends, rows);
    });
  }

  /** The text of a formula of its own, also where several cells share one. */
  own(f: Formula): string {
    return filled(f.text, f.sheet, this.#known, f.down, f.along);
  }
  /** Cells of the last row or a range that ends there, which a formula reads and which do not take the new rows in. */
  readsOnlyLast(text: string, at: { sheet: number; row: number; column: number }): boolean {
    const { last, left, right } = this.#plan;
    let isAny = false;
    const from = this.#here(at.sheet, at.row, at.column);
    this.#each(text, at.sheet, '', (cells) => {
      const reach = endsOf(cells)?.reach;
      if (reach?.bottom === last && reach.left <= right && reach.right >= left)
        isAny ||= reachAfter(this.#plan, reach, from)[1] === last;
      return cells;
    });
    return isAny;
  }
  /** Whether a reference would go down, and whether it ends where the data ended. */
  of(text: string, sheet: number): { goesDown: boolean; isShort: boolean } {
    const out = { goesDown: false, isShort: false };
    try {
      rewritten(text, sheet, this.#known, (cells, sheets) => {
        const reach =
          sheets === 'outside' || !sheets.includes(this.#sheet) ? undefined : endsOf(cells)?.reach;
        if (reach === undefined) return cells;
        const [, bottom] = reachAfter(this.#plan, reach, null);
        if (rowAfter(this.#plan, reach.bottom) !== reach.bottom) out.goesDown = true;
        else if (bottom !== reach.bottom) out.isShort = true;
        return cells;
      });
    } catch (e) {
      if (!(e instanceof Unbounded)) throw e;
    }
    return out;
  }
}
/** Whether some cell of these reads across the place where the rows come in. */
const isTorn = (areas: readonly Area[], by: number, last: number): boolean =>
  areas.some((a) =>
    by > 0 ? a.top <= last && a.bottom > last - by : by < 0 && a.bottom > last && a.top <= last - by,
  );
