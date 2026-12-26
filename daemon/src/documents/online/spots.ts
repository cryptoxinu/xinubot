import { createHash } from 'node:crypto';
import type { Holds } from '../../connections/files/steps.ts';
import type { Grid } from '../grid.ts';
import { broken } from '../limits.ts';
import { placeText, refOf } from '../refs.ts';
import type { Table } from '../tables.ts';
import type { Book } from '../xlsx/workbook.ts';
import type { OnlineSheet } from './google.ts';
import { alike } from '../../connections/files/formulas.ts';
import { numberOf } from './holds.ts';

export type { Holds } from '../../connections/files/steps.ts';
export { holdsOf } from './holds.ts';

/** One sheet of a file online, with what is asked of it again and again. */
export class Page {
  readonly name: string;
  readonly grid: Grid;
  readonly online: OnlineSheet;
  readonly #rows = new Map<number, Map<Holds, number[]>>();
  #prints: Map<string, number[]> | null = null;
  constructor(name: string, grid: Grid, online: OnlineSheet) {
    [this.name, this.grid, this.online] = [name, grid, online];
  }

  at(row: number, column: number): Holds {
    const { grid, online } = this;
    const cell = grid.find(row, column);
    if (cell < 0) return '';
    const formula = grid.formulas.get(cell);
    if (formula !== undefined) return `f:=${formula}`;
    if (online.filled.has(cell)) return `w:${grid.shown(cell)}`;
    const n = grid.exact(cell) ?? online.olds?.get(cell);
    if (n !== undefined) return numberOf(n);
    const text = grid.textOf(cell);
    if (text !== null) return text === '' ? '' : `s:${text}`;
    const v = grid.value(cell);
    if (v.kind === 'bool') return `b:${v.text}`;
    return `w:${v.text}`;
  }
  /** The rows of the whole sheet that hold this in this column. */
  rowsWith(column: number, holds: Holds): readonly number[] {
    let known = this.#rows.get(column);
    if (known === undefined) {
      known = new Map();
      const { used } = this.grid;
      if (used !== null)
        this.grid.each({ ...used, left: column, right: column }, (_, row) => {
          const own = this.at(row, column);
          const rows = known?.get(own);
          if (rows === undefined) known?.set(own, [row]);
          else rows.push(row);
        });
      this.#rows.set(column, known);
    }
    return known.get(holds) ?? [];
  }
  /**
   * All that a row holds with its formulas, each as it reads from its row, so that it is the same after the row has
   * moved. Rows that go are compared by this one (rule 30).
   */
  whole(row: number, of?: { left: number; right: number }): string {
    const out: [number, Holds][] = [];
    const { used } = this.grid;
    if (used !== null)
      this.grid.each({ ...used, ...of, top: row, bottom: row }, (_, r, column) => {
        const own = this.at(r, column);
        if (own !== '' && !own.startsWith('w:')) out.push([column, fromRow(own, r)]);
      });
    return out.length === 0 ? '' : digest(JSON.stringify(out));
  }
  /** What a row holds, but for what formulas work out. `but`: columns that are left out. `of`: no others than these. */
  print(row: number, but?: ReadonlySet<number>, of?: { left: number; right: number }): string {
    const out: [number, Holds][] = [];
    const { used } = this.grid;
    if (used !== null)
      this.grid.each({ ...used, ...of, top: row, bottom: row }, (_, r, column) => {
        const own = this.at(r, column);
        if (own === '' || own.startsWith('f:') || own.startsWith('w:') || but?.has(column) === true) return;
        out.push([column, own]);
      });
    return out.length === 0 ? '' : digest(JSON.stringify(out));
  }
  /**
   * Where a row of another moment stands now: in its old place when that holds the same, else where alone the same is
   * found. An empty one goes by the row above it.
   */
  follows(was: Page, row: number): number | null {
    let named = row;
    while (named >= 1 && was.print(named) === '') named--;
    const at = named < 1 ? 0 : this.#same(was.print(named), named);
    if (at === null) return null;
    for (let i = 1; i <= row - named; i++) if (this.print(at + i) !== '') return null;
    return at + row - named;
  }
  #same(print: string, row: number): number | null {
    if (this.print(row) === print) return row;
    const rows = this.rowsLike(print);
    return rows.length === 1 ? (rows[0] ?? null) : null;
  }
  /** The rows of the whole sheet with this print. */
  rowsLike(print: string): readonly number[] {
    if (this.#prints === null) {
      this.#prints = new Map();
      for (let r = this.grid.used?.top ?? 1; r <= this.bottom; r++) {
        const own = this.print(r);
        const rows = this.#prints.get(own);
        if (rows === undefined) this.#prints.set(own, [r]);
        else rows.push(r);
      }
    }
    return this.#prints.get(print) ?? [];
  }
  get bottom(): number {
    return this.grid.used?.bottom ?? 0;
  }
}
/** Texts, names of sheets, and places in the letters and numbers of a sheet. */
const PLACES = /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.$])(\$?[A-Z]{1,3})(\d+)(?![\p{L}\p{N}_(.])/giu;
/** A formula with the rows that move with it by how far away they are. Anything else is as it was. */
export const fromRow = (holds: Holds, row: number): Holds =>
  holds.startsWith('f:')
    ? `f:${alike(
        holds
          .slice(2)
          .replaceAll(PLACES, (all, column?: string, to?: string) =>
            column === undefined || to === undefined ? all : `${column}{${Number(to) - row}}`,
          ),
      )}`
    : holds;
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

export type Pages = ReadonlyMap<number, Page>;
export async function pagesOf(book: Book): Promise<Pages> {
  const out = new Map<number, Page>();
  for (const { name, part } of book.entries) {
    const [sheet, online] = [part === null ? null : await book.sheet(name), book.online?.get(name)];
    if (sheet !== null && online !== undefined) out.set(online.id, new Page(name, sheet.grid, online));
  }
  if (out.size === 0) throw broken('it has no sheet with cells');
  return out;
}

/**
 * A cell as an edit means it: not by the number of its row, for others put rows in and sort, but by what stands in its
 * row and above it. A row is known by a value that no other row has in that column. One without such a value is the same
 * only where it stood, with all that stood in it.
 */
export interface Spot {
  sheetId: number;
  /** Where it was when it was looked at. */
  row: number;
  column: number;
  /** The name above it. */
  header?: Holds;
  key?: { column: number; holds: Holds; header?: Holds };
  /** Of a row without a key: what else it holds, but for the columns that the edit changes. */
  print?: { text: string; but: number[]; isAlone?: true };
}

/** What names a row best is a word or a mark; two rows have one price sooner than one name. */
const LONGEST_KEY = 400;
/**
 * `edited`: the columns that the edit itself changes: in this row, in this one and the two beside it, and in the row with
 * the names.
 */
export function spotAt(
  page: Page,
  at: { row: number; column: number },
  table: Pick<Table, 'range' | 'headerRows'> | undefined,
  edited: { row: ReadonlySet<number>; near: ReadonlySet<number>; names: ReadonlySet<number> },
): Spot {
  const { row, column } = at;
  const spot = { sheetId: page.online.id, row, column };
  const isData = table !== undefined && row >= table.range.top + table.headerRows;
  const nameRow = table === undefined ? 0 : table.range.top + table.headerRows - 1;
  const header = (of: number): { header?: Holds } => {
    const name = isData && table.headerRows > 0 && !edited.names.has(of) ? page.at(nameRow, of) : '';
    return name === '' ? {} : { header: name };
  };
  if (isData)
    for (const isWord of [true, false])
      for (let c = table.range.left; c <= table.range.right; c++) {
        const holds = page.at(row, c);
        const isKind = isWord ? holds.startsWith('s:') : holds.startsWith('n:');
        if (!isKind || edited.row.has(c) || holds.length > LONGEST_KEY) continue;
        if (page.rowsWith(c, holds).length === 1)
          return { ...spot, ...header(column), key: { column: c, holds, ...header(c) } };
      }
  const print = { text: around(page, row, edited.near), but: [...edited.near] };
  return { ...spot, ...header(column), print };
}
/** The place of a formula that rows are put in or taken out above, so nothing is said of the rows beside its own. */
export const lonelySpot = (page: Page, row: number, column: number): Spot => ({
  ...{ sheetId: page.online.id, row, column },
  print: { text: page.print(row), but: [], isAlone: true },
});
/** All else in the row, or in the rows beside it when there is nothing. */
const around = (page: Page, row: number, but: ReadonlySet<number>): string => {
  const own = page.print(row, but);
  return own === '' ? `${row === 1 ? '' : page.print(row - 1, but)}/${page.print(row + 1, but)}` : own;
};

/** The row in which the cell stands now. Null: nobody can say it any more. */
export function rowOf(page: Page | undefined, s: Spot): number | null {
  if (page === undefined) return null;
  const isUnder = (row: number, column: number, header: Holds | undefined): boolean =>
    header === undefined || page.rowsWith(column, header).some((r) => r < row);
  const row = ((): number | null => {
    if (s.key === undefined) {
      const is = s.print?.isAlone ? page.print(s.row) : around(page, s.row, new Set(s.print?.but));
      return is === s.print?.text ? s.row : null;
    }
    const rows = page.rowsWith(s.key.column, s.key.holds);
    return rows.length === 1 && isUnder(rows[0] ?? 0, s.key.column, s.key.header) ? (rows[0] ?? null) : null;
  })();
  return row !== null && isUnder(row, s.column, s.header) ? row : null;
}
export const nameOf = (page: Pick<Page, 'name'>, row: number, column: number): string =>
  placeText(page.name, refOf(row, column));
