import {
  type Decimal,
  ZERO,
  add,
  average,
  compare,
  format,
  isClose,
  magnitude,
  parse,
  slackOf,
} from '../decimal.ts';
import type { Grid } from '../grid.ts';
import { DocFault } from '../limits.ts';
import { type Range, overlap } from '../refs.ts';
import { plural } from '../telling.ts';
import { type Area, type PlainFn, plainCall } from './formula.ts';
import type { Book } from './workbook.ts';

/** Cells that the checks of one call look at. Past it a stored value stays what it is: the app's last result. */
const MOST_CELLS = 20_000_000;
/** Sums of sums of sums. A longer chain than this is no plain total. */
const MOST_DEEP = 200;
/** So many ranges are looked through for the sheets that they name. After that each sheet is, once and whole. */
const MOST_RANGES = 1_000;

interface Place {
  grid: Grid;
  range: Range;
}

/** One column from a first row down to where it was added up last: a running total reads each cell once. */
interface Strip {
  bottom: number;
  sum: Decimal;
  size: Decimal;
  count: number;
  min: Decimal | null;
  max: Decimal | null;
  /** A cell in it has no value that can be used. */
  isBroken: boolean;
  /** A number in it has more digits than count here. It is one for `COUNT`, and nothing else is known of it. */
  hasLong: boolean;
}
type Totals = Omit<Strip, 'bottom'>;
const NOTHING: Totals = {
  ...{ sum: ZERO, size: ZERO, count: 0, min: null, max: null },
  ...{ isBroken: false, hasLong: false },
};

const least = (a: Decimal | null, b: Decimal | null): Decimal | null =>
  a === null ? b : b === null || compare(a, b) <= 0 ? a : b;
const most = (a: Decimal | null, b: Decimal | null): Decimal | null =>
  a === null ? b : b === null || compare(a, b) >= 0 ? a : b;
const joined = (a: Totals, b: Totals): Totals => ({
  ...{ sum: add(a.sum, b.sum), size: add(a.size, b.size), count: a.count + b.count },
  ...{ min: least(a.min, b.min), max: most(a.max, b.max) },
  ...{ isBroken: a.isBroken || b.isBroken, hasLong: a.hasLong || b.hasLong },
});

/** One of the cells as it stands: nothing was added to it, so the others allow it no difference. */
const chosen = (value: Decimal): { value: Decimal; slack: number } => ({
  value,
  slack: slackOf(magnitude(value), 1),
});

/**
 * Works out every plain `SUM`, `AVERAGE`, `COUNT`, `MIN` and `MAX` itself and marks a stored value that is another one
 * (L45, rule 9). A sum of such sums is worked out from the right ones.
 */
export class SumCheck {
  readonly #book: Book;
  readonly #strips = new Map<Grid, Map<string, Strip>>();
  readonly #seen = new Map<Grid, Set<number>>();
  readonly #calls = new Map<string, ReturnType<typeof plainCall>>();
  readonly #grids = new Map<string, Grid>();
  /** Ranges, and whole sheets, whose formulas were looked through for the sheets that they name. */
  readonly #done = new Set<string>();
  readonly #whole = new Set<Grid>();
  #cells = 0;
  /** Sums over a sheet that is not there or could not be opened. */
  #unopened = 0;

  constructor(book: Book) {
    this.#book = book;
  }
  get #isWhole(): boolean {
    return this.#cells <= MOST_CELLS;
  }
  /** What was to be worked out again and was not. */
  get doubts(): string[] {
    return [
      ...(this.#isWhole
        ? []
        : [
            '1 check was not finished: there are more sums than one call works out again. The rest is as the app stored it.',
          ]),
      ...(this.#unopened === 0
        ? []
        : [
            `${plural(this.#unopened, 'sum')} of cells on a sheet that could not be opened ${this.#unopened === 1 ? 'was' : 'were'} not worked out again, so what is stored may be old.`,
          ]),
    ];
  }

  /** Checks the formulas in this range, and those that they add up. */
  async check(grid: Grid, range: Range | null = grid.used): Promise<void> {
    if (range === null || grid.formulas.size === 0) return;
    await this.#load(grid, range);
    for (const cell of this.#formulasIn(grid, range)) this.#verify(grid, cell, 0);
  }

  #call(formula: string): ReturnType<typeof plainCall> {
    let call = this.#calls.get(formula);
    if (call === undefined) this.#calls.set(formula, (call = plainCall(formula)));
    return call;
  }

  #formulasIn(grid: Grid, range: Range): number[] {
    const cells: number[] = [];
    // Few formulas on a large sheet are found quicker by their list.
    for (const cell of grid.formulas.keys()) {
      const column = grid.columnOf(cell);
      if (column >= range.left && column <= range.right && this.#isInRows(grid, cell, range))
        cells.push(cell);
    }
    return cells;
  }
  #isInRows(grid: Grid, cell: number, range: Range): boolean {
    const [first, last] = [grid.placeOf(range.top), grid.placeOf(range.bottom + 1)];
    return first < last && cell >= grid.bounds(first)[0] && cell < grid.bounds(last - 1)[1];
  }

  /** Reads the sheets that these formulas name, and what the formulas there name. */
  async #load(grid: Grid, range: Range): Promise<void> {
    this.#grids.set(grid.name.toLowerCase(), grid);
    const left: Place[] = [];
    const walk = (to: Place): void => {
      if (this.#whole.has(to.grid)) return;
      const r = this.#done.size < MOST_RANGES ? to.range : to.grid.used;
      const key = r === null ? '' : `${to.grid.name}!${r.top}:${r.left}:${r.bottom}:${r.right}`;
      if (r === null || this.#done.has(key)) return;
      this.#done.add(key);
      if (r === to.grid.used) this.#whole.add(to.grid);
      left.push({ grid: to.grid, range: r });
    };
    walk({ grid, range });
    for (let place = left.pop(); place !== undefined; place = left.pop()) {
      const { grid: home } = place;
      for (const cell of this.#formulasIn(home, place.range))
        for (const area of this.#call(home.formulas.get(cell) ?? '')?.areas ?? []) {
          const name = this.#sheetOf(area, home);
          if (name === null) continue;
          if (name === home.name.toLowerCase()) {
            // Running totals name each other thousands of times: their sheet is looked through once, and whole.
            if (home.used !== null) walk({ grid: home, range: home.used });
            continue;
          }
          const other = this.#grids.get(name) ?? (await this.#open(name));
          if (other === null) continue;
          this.#grids.set(name, other);
          const to = this.#placeOf(area, home);
          if (to !== null) walk(to);
        }
    }
  }
  /** Null for a sheet that is not there, or for which there is no room beside those that the question needs. */
  async #open(name: string): Promise<Grid | null> {
    try {
      return (await this.#book.sheet(name))?.grid ?? null;
    } catch (e) {
      if (e instanceof DocFault && e.code === 'too_large') return null;
      throw e;
    }
  }
  #sheetOf(area: Area, grid: Grid): string | null {
    if ('number' in area) return null;
    if ('table' in area)
      return (
        this.#book.tables
          .find((t) => t.name.toLowerCase() === area.table.toLowerCase())
          ?.sheet.toLowerCase() ?? null
      );
    return (area.sheet ?? grid.name).toLowerCase();
  }

  /** Where an area lies, cut to the cells there are. Null when that cannot be said. */
  #placeOf(area: Area, home: Grid): Place | null {
    const name = this.#sheetOf(area, home);
    const grid = name === null ? undefined : this.#grids.get(name);
    if (grid === undefined || 'number' in area) return null;
    if ('range' in area) return { grid, range: area.range };
    const table = this.#book.tables.find((t) => t.name.toLowerCase() === area.table.toLowerCase());
    if (table === undefined || table.headerRows !== 1) return null;
    for (let column = table.range.left; column <= table.range.right; column++)
      if (grid.shown(grid.find(table.range.top, column)).toLowerCase() === area.column.toLowerCase())
        return {
          grid,
          range: {
            ...{ top: table.range.top + 1, bottom: table.range.bottom - table.totalsRows },
            ...{ left: column, right: column },
          },
        };
    return null;
  }

  #verify(grid: Grid, cell: number, deep: number): void {
    const seen = this.#seen.get(grid) ?? new Set<number>();
    this.#seen.set(grid, seen);
    if (seen.has(cell) || deep > MOST_DEEP || grid.unchecked.has(cell)) return;
    const call = this.#call(grid.formulas.get(cell) ?? '');
    if (call === null) return;
    // Marked before it is worked out, so that a sum that holds itself ends here.
    seen.add(cell);
    const stored = grid.digits(cell);
    const [was, made] = [stored === null ? null : parse(stored), this.#work(call, grid, deep)];
    if (was !== null && call.areas.some((a) => this.#isUnopened(a, grid))) this.#unopened++;
    if (was === null || made === null || isClose(was, made.value, made.slack)) return;
    grid.differs.set(cell, format(made.value));
  }

  /** Another file is none of its sheets: nobody works out what stands there, whatever the formula. */
  #isUnopened(area: Area, home: Grid): boolean {
    const name = this.#sheetOf(area, home);
    return name !== null && !name.includes('[') && !this.#grids.has(name);
  }

  #work(
    call: { fn: PlainFn; areas: Area[] },
    home: Grid,
    deep: number,
  ): { value: Decimal; slack: number } | null {
    let all = NOTHING;
    for (const area of call.areas) {
      if ('number' in area) {
        const n = parse(area.number) ?? ZERO;
        all = joined(all, { ...NOTHING, sum: n, size: magnitude(n), count: 1, min: n, max: n });
        continue;
      }
      const place = this.#placeOf(area, home);
      if (place === null) return null;
      const range = place.grid.used === null ? null : overlap(place.range, place.grid.used);
      for (let column = range?.left ?? 1; range !== null && column <= range.right; column++)
        all = joined(all, this.#strip(place.grid, column, range.top, range.bottom, deep));
      if (!this.#isWhole) return null;
    }
    if (all.isBroken || (all.hasLong && call.fn !== 'COUNT')) return null;
    const slack = slackOf(all.size, all.count);
    switch (call.fn) {
      case 'SUM':
        return { value: all.sum, slack };
      case 'COUNT':
        return { value: { c: BigInt(all.count), e: 0 }, slack: 0 };
      case 'AVERAGE':
        return all.count === 0 ? null : { value: average(all.sum, all.count), slack };
      case 'MIN':
        return chosen(all.min ?? ZERO);
      case 'MAX':
        return chosen(all.max ?? ZERO);
    }
  }

  #strip(grid: Grid, column: number, top: number, bottom: number, deep: number): Totals {
    const strips = this.#strips.get(grid) ?? new Map<string, Strip>();
    this.#strips.set(grid, strips);
    const key = `${column}:${top}`;
    const known = strips.get(key);
    // A copy: a sum further down that is worked out on the way may add up the same column from the same row.
    const strip: Strip = {
      ...(known !== undefined && known.bottom <= bottom ? known : { ...NOTHING, bottom: top - 1 }),
    };
    for (let i = grid.placeOf(strip.bottom + 1); i < grid.rows && grid.rowNumber(i) <= bottom; i++) {
      if (++this.#cells > MOST_CELLS) return { ...strip, isBroken: true };
      const cell = grid.findIn(i, column);
      if (cell < 0) continue;
      if (grid.formulas.has(cell)) this.#verify(grid, cell, deep + 1);
      const status = grid.status(cell);
      const digits = grid.worked(cell);
      const n = digits === null ? null : parse(digits);
      if (n === null) {
        // A text and a truth value in a range count nothing; what has no value, or is a day of another kind, stops it.
        const { kind } = grid.value(cell);
        if (status === 'error' || status === 'no_value' || kind === 'date' || kind === 'datetime')
          strip.isBroken = true;
        else if (kind === 'text' && grid.textOf(cell) === null) {
          strip.hasLong = true;
          strip.count++;
        }
        continue;
      }
      strip.sum = add(strip.sum, n);
      strip.size = add(strip.size, magnitude(n));
      strip.count++;
      strip.min = least(strip.min, n);
      strip.max = most(strip.max, n);
    }
    strip.bottom = bottom;
    if ((strips.get(key)?.bottom ?? 0) <= bottom) strips.set(key, strip);
    return { ...strip };
  }
}
