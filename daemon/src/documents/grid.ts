import { cellDigits } from './decimal.ts';
import { type Format, shown } from './formats.ts';
import { type Moment, momentOf } from './dates.ts';
import { DocFault, LIMITS, broken, tooLarge } from './limits.ts';
import { type Range, isIn, refOf } from './refs.ts';
import type { Cell, CellValue, Status } from './types.ts';

/** What a cell holds in the file. */
export const HOLDS = { number: 1, shared: 2, text: 3, bool: 4, error: 5, moment: 6, nothing: 7 } as const;
type Holds = (typeof HOLDS)[keyof typeof HOLDS];

/** A value as the questions use it. `text`: the digits, the text, the day, or the name of an error. */
export interface Value {
  kind: 'empty' | 'number' | 'text' | 'bool' | 'date' | 'datetime' | 'bad';
  text: string;
  status: Status;
  unit?: string;
  percent?: true;
}
export const EMPTY: Value = { kind: 'empty', text: '', status: 'ok' };

const GENERAL: Format = { code: 'General', kind: 'number' };

/** What belongs to the whole workbook and is needed to understand a cell. */
export interface Shared {
  strings: readonly string[];
  formats: readonly Format[];
  from1904: boolean;
  /** The workbook does not say that its stored values are up to date. */
  unverified: boolean;
}

/** A list of small numbers that grows. */
class Numbers<T extends Int32Array | Uint16Array | Uint8Array> {
  #data: T;
  length = 0;
  readonly #make: (n: number) => T;
  constructor(make: (n: number) => T) {
    this.#make = make;
    this.#data = make(1024);
  }
  push(value: number): void {
    if (this.length === this.#data.length) {
      const next = this.#make(this.length * 2);
      next.set(this.#data);
      this.#data = next;
    }
    this.#data[this.length++] = value;
  }
  at(i: number): number {
    return this.#data[i] ?? 0;
  }
}

/** Counts the cells of all sheets that one call holds. */
export class Room {
  #cells = 0;
  take(): void {
    if (++this.#cells > LIMITS.cells)
      throw tooLarge(`the file has more than ${LIMITS.cells / 1_000_000} million cells with content`);
  }
}

/** The cells of one sheet, packed: a list of objects for a million cells would not fit in the process. */
export class Grid {
  readonly name: string;
  readonly shared: Shared;
  readonly #room: Room;
  readonly #rows = new Numbers((n) => new Int32Array(n));
  readonly #starts = new Numbers((n) => new Int32Array(n));
  readonly #columns = new Numbers((n) => new Uint16Array(n));
  readonly #holds = new Numbers((n) => new Uint8Array(n));
  readonly #styles = new Numbers((n) => new Uint16Array(n));
  readonly #values: (string | number)[] = [];
  readonly #moments = new Map<string, Moment | null>();
  /** By the number of the cell. */
  readonly formulas = new Map<number, string>();
  /** Formulas of which not every reference is understood. Nobody works them out again. */
  readonly unchecked = new Set<number>();
  /** Sums that are not what the app stored, with what code worked out. */
  readonly differs = new Map<number, string>();
  readonly hiddenRows = new Set<number>();
  /** The sheet hides its rows, but for those that it lists. */
  hidesRows = false;
  hiddenColumns: Range[] = [];
  /** Lines of a text file with more or fewer fields than the most of them. */
  readonly uneven = new Set<number>();
  merges: Range[] = [];
  used: Range | null = null;

  constructor(name: string, shared: Shared, room: Room) {
    this.name = name;
    this.shared = shared;
    this.#room = room;
  }

  get cells(): number {
    return this.#values.length;
  }
  get rows(): number {
    return this.#rows.length;
  }

  /** The cells come row by row and, in a row, from left to right, as every spreadsheet writes them. */
  add(row: number, column: number, holds: Holds, value: string | number, style = 0): number {
    const at = this.#values.length;
    const last = this.rows === 0 ? 0 : this.#rows.at(this.rows - 1);
    if (row < last || (row === last && column <= this.#columns.at(at - 1)))
      throw broken('its cells are out of order or a cell occurs twice');
    this.#room.take();
    if (row !== last) {
      this.#rows.push(row);
      this.#starts.push(at);
    }
    this.#columns.push(column);
    this.#holds.push(holds);
    this.#styles.push(style);
    this.#values.push(value);
    const u = this.used;
    if (u === null) this.used = { top: row, bottom: row, left: column, right: column };
    else {
      u.bottom = row;
      if (column < u.left) u.left = column;
      if (column > u.right) u.right = column;
    }
    return at;
  }

  rowNumber(i: number): number {
    return this.#rows.at(i);
  }
  columnOf(cell: number): number {
    return this.#columns.at(cell);
  }
  /** The place of a cell as text. */
  refOf(cell: number): string {
    let [low, high] = [0, this.rows];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#starts.at(middle) <= cell) low = middle + 1;
      else high = middle;
    }
    return refOf(this.#rows.at(low - 1), this.columnOf(cell));
  }
  /** The first cell of the row at this place, and the one after its last. */
  bounds(i: number): [from: number, to: number] {
    return [this.#starts.at(i), i + 1 < this.rows ? this.#starts.at(i + 1) : this.cells];
  }
  /** The place of the first row that is not above this one. */
  placeOf(row: number): number {
    let [low, high] = [0, this.rows];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#rows.at(middle) < row) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  /** The number of the cell, or -1 when nothing is there. */
  find(row: number, column: number): number {
    const i = this.placeOf(row);
    return i < this.rows && this.#rows.at(i) === row ? this.findIn(i, column) : -1;
  }
  /** The same in a row whose place is known. */
  findIn(i: number, column: number): number {
    let low = this.#starts.at(i);
    const end = i + 1 < this.rows ? this.#starts.at(i + 1) : this.#columns.length;
    // In a row without a gap it stands at once where it belongs, and with gaps never behind that.
    const guess = low + column - this.#columns.at(low);
    if (guess < low) return -1;
    if (guess < end && this.#columns.at(guess) === column) return guess;
    let high = Math.min(end, guess);
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#columns.at(middle) < column) low = middle + 1;
      else high = middle;
    }
    return low < end && this.#columns.at(low) === column ? low : -1;
  }

  /** Calls for every cell with content in the range, row by row. */
  each(range: Range, call: (cell: number, row: number, column: number) => void): void {
    for (let i = this.placeOf(range.top); i < this.rows; i++) {
      const row = this.#rows.at(i);
      if (row > range.bottom) return;
      const [from, to] = this.bounds(i);
      for (let cell = from; cell < to; cell++) {
        const column = this.#columns.at(cell);
        if (column > range.right) break;
        if (column >= range.left) call(cell, row, column);
      }
    }
  }

  format(cell: number): Format {
    return this.shared.formats[this.#styles.at(cell)] ?? GENERAL;
  }

  /** The digits of a number cell as they are stored, whatever its format; null for any other. */
  digits(cell: number): string | null {
    return this.#holds.at(cell) === HOLDS.number
      ? (cellDigits(String(this.#values[cell] ?? '')) ?? null)
      : null;
  }
  /** The number itself, with whatever lies beyond the digits that a spreadsheet shows. Null for any other cell. */
  exact(cell: number): number | null {
    return this.#holds.at(cell) === HOLDS.number ? Number(this.#values[cell]) : null;
  }
  /** The same with what code worked out in place of a sum that is old. For other sums only: no reader gets it. */
  worked(cell: number): string | null {
    return this.differs.get(cell) ?? this.digits(cell);
  }
  /** The text of a cell that holds one. */
  textOf(cell: number): string | null {
    if (cell < 0) return null;
    const holds = this.#holds.at(cell);
    const raw = this.#values[cell] ?? '';
    return holds === HOLDS.shared
      ? (this.shared.strings[Number(raw)] ?? '')
      : holds === HOLDS.text
        ? String(raw)
        : null;
  }
  isError(cell: number): boolean {
    const holds = this.#holds.at(cell);
    return holds === HOLDS.error || holds === HOLDS.nothing;
  }

  status(cell: number): Status {
    const holds = this.#holds.at(cell);
    if (holds === HOLDS.nothing) return 'no_value';
    if (holds === HOLDS.error) return 'error';
    if (!this.formulas.has(cell)) return 'ok';
    return this.differs.has(cell) ? 'differs' : this.shared.unverified ? 'unverified' : 'cached';
  }

  /** What the cell means: a number with its unit, a day, a text. */
  value(cell: number): Value {
    if (cell < 0) return EMPTY;
    const status = this.status(cell);
    const raw = this.#values[cell] ?? '';
    switch (this.#holds.at(cell) as Holds) {
      case HOLDS.number:
        return this.#number(cell, String(raw), status);
      case HOLDS.shared:
        return text(this.shared.strings[Number(raw)] ?? '', status);
      case HOLDS.text:
        return text(String(raw), status);
      case HOLDS.bool:
        return { kind: 'bool', text: raw === '1' ? 'true' : 'false', status };
      case HOLDS.moment:
        return { kind: String(raw).includes('T') ? 'datetime' : 'date', text: String(raw), status };
      case HOLDS.error:
      case HOLDS.nothing:
        return { kind: 'bad', text: String(raw), status };
    }
  }

  /** Days come again and again in a column. */
  #moment(digits: string): Moment | null {
    let moment = this.#moments.get(digits);
    if (moment === undefined) {
      moment = momentOf(digits, this.shared.from1904);
      if (this.#moments.size < 10_000) this.#moments.set(digits, moment);
    }
    return moment;
  }

  #number(cell: number, raw: string, status: Status): Value {
    const digits = cellDigits(raw);
    // Checked when the sheet was read, so it is a number; it only has too many digits to be one here.
    if (digits == null) return { kind: 'text', text: raw, status };
    const f = this.format(cell);
    if (f.kind === 'date' || f.kind === 'datetime') {
      const moment = this.#moment(digits);
      if (moment !== null)
        return 'date' in moment
          ? { kind: 'date', text: moment.date, status }
          : { kind: 'datetime', text: moment.datetime, status };
    }
    return {
      ...{ kind: 'number', text: digits, status },
      ...(f.kind === 'percent' ? { percent: true } : {}),
      ...(f.kind === 'time' ? { unit: 'days' } : f.unit === undefined ? {} : { unit: f.unit }),
    };
  }

  /** How the app shows it. */
  shown(cell: number): string {
    if (cell < 0) return '';
    const v = this.value(cell);
    if (this.#holds.at(cell) !== HOLDS.number || v.kind === 'text') return v.text;
    const digits = this.digits(cell) ?? '';
    const f = this.format(cell);
    if (v.kind === 'date' || v.kind === 'datetime')
      return f.code.startsWith('yyyy-mm-dd')
        ? v.text.replace('T', ' ')
        : shown(f, this.shared.from1904 ? String(Number(digits) + 1462) : digits);
    return shown(f, digits);
  }

  /** What a cell holds as the file has it, before any format: its kind and the value. Two ways to keep a text are one. */
  #rawOf(cell: number): [kind: string, raw: string | number] {
    const text = this.textOf(cell);
    if (text !== null) return ['text', text];
    const exact = this.exact(cell);
    return exact === null ? [String(this.#holds.at(cell)), this.#values[cell] ?? ''] : ['number', exact];
  }
  /** Whether this cell holds just what the cell `at` of another sheet does, and shows it in the same way. */
  holdsSame(cell: number, other: Grid, at: number): boolean {
    const [[kind, raw], [theirKind, theirs]] = [this.#rawOf(cell), other.#rawOf(at)];
    return (
      kind === theirKind &&
      Object.is(raw, theirs) &&
      this.formulas.get(cell) === other.formulas.get(at) &&
      this.shown(cell) === other.shown(at)
    );
  }

  cell(row: number, column: number): Cell {
    const at = this.find(row, column);
    const formula = this.formulas.get(at);
    return {
      ref: refOf(row, column),
      value: plain(this.value(at)),
      shown: this.shown(at),
      ...(formula === undefined ? {} : { formula: `=${formula}` }),
      status: at < 0 ? 'ok' : this.status(at),
    };
  }

  isHidden(row: number): boolean {
    return this.hiddenRows.has(row);
  }
  /** The first cell of the merged range that covers this one, or the cell itself. */
  mergeAt(row: number, column: number): Range | null {
    return this.merges.find((m) => isIn(m, row, column)) ?? null;
  }
}

/** The blank that a formula gives (`IF(A1="","",…)`) is a known nothing. */
const text = (t: string, status: Status): Value => ({ kind: t === '' ? 'empty' : 'text', text: t, status });

/** The value for a reader outside. One that is not known is null, and its status says so. */
export function plain(v: Value): CellValue {
  switch (v.kind) {
    case 'empty':
    case 'bad':
      return null;
    case 'number':
      return { n: v.text };
    case 'text':
      return v.text;
    case 'bool':
      return v.text === 'true';
    case 'date':
      return { date: v.text };
    case 'datetime':
      return { datetime: v.text };
  }
}

/** The one place that says how many rows and columns there may be. */
export function checkPlace(row: number, column: number): void {
  if (row < 1 || row > LIMITS.rows || column < 1 || column > LIMITS.columns)
    throw new DocFault('invalid_file', 'the file is damaged or unsafe: a cell lies outside the sheet');
}
