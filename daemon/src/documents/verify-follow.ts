import { type ArrangePlan, areaAfter } from './arrange.ts';
import { failed } from './limits.ts';
import { type Range, columnOf, parseRange, rangeText } from './refs.ts';
import { PIECES } from './verify-marks.ts';
import { BY_PLACE, plainCall } from './xlsx/formula.ts';
import type { Book } from './xlsx/workbook.ts';

const COLUMNS =
  /"(?:[^"]|"")*"|(?:(?<sheet>'(?:[^']|'')+'|[\p{L}\p{N}_.[\]:]+)!)?(?<![\p{L}\p{N}_.$\]])\$?(?<left>[A-Za-z]{1,3}):\$?(?<right>[A-Za-z]{1,3})(?![\p{L}\p{N}_.(!$[])/gu;
/** A word that can be a name or a table. Not one for the names or the totals of a table, or for its own row. */
const WORDS =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'!|\[(?:[^[\]]|\[[^\]]*\])*\]|(?<word>[\p{L}_\\][\p{L}\p{N}_.\\?]*)(?![\p{L}\p{N}_.\\?!(])(?!\[\[?(?:@|#This Row|#Headers|#Totals))/giu;
const sheetOf = (named: string | undefined, sheet: string): string =>
  (named?.replaceAll(/^'|'$/g, '').replaceAll("''", "'") ?? sheet).toLowerCase();

/** Every place that a formula writes out, whole columns as well. */
export function* placesIn(text: string, sheet: string): Generator<{ sheet: string; range: Range }> {
  for (const m of text.matchAll(PIECES)) {
    const range = parseRange(m.groups?.['cells']?.replaceAll('$', '') ?? '');
    if (range !== null) yield { sheet: sheetOf(m.groups?.['sheet'], sheet), range };
  }
  for (const m of text.matchAll(COLUMNS)) {
    const { left, right, sheet: named } = m.groups ?? {};
    if (left === undefined || right === undefined) continue;
    const [a, b] = [columnOf(left), columnOf(right)];
    const range = { top: 1, bottom: Infinity, left: Math.min(a, b), right: Math.max(a, b) };
    yield { sheet: sheetOf(named, sheet), range };
  }
}

/** The names and tables that a formula uses, in lower case. */
export const namedIn = (text: string): string[] =>
  [
    ...text
      .replaceAll(PIECES, (all) => (all.startsWith('[') ? all : ' '))
      .replaceAll(COLUMNS, ' ')
      .matchAll(WORDS),
  ].flatMap((m) => m.groups?.['word']?.toLowerCase() ?? []);

/** For which cell a formula is written, by its row. */
export type Written =
  /** One that stands in the rows of data, and keeps to its own row. */
  | { is: 'cell'; row: number | null }
  /** A name. */
  | { is: 'name' }
  /** The formula of a whole column, written for its first row. */
  | { is: 'column'; row: number }
  /** A format or a rule for these cells, written for the first of them. */
  | { is: 'rule'; areas: readonly Range[] };

/**
 * What the formulas of the old file have to say in the new one, and which of them have another result. It shares nothing
 * with the writer but the plan.
 */
export class Expected {
  readonly #plan: ArrangePlan;
  readonly #rows: ReadonlyMap<number, number>;
  /** The sheets in their order, for a reference to several of them. */
  readonly #sheets: string[];
  /** Names and tables that hold all of the rows. */
  readonly #wide = new Set<string>();
  constructor(
    plan: ArrangePlan,
    book: Book,
    names: readonly { name: string; scope: string; text: string }[],
  ) {
    this.#plan = plan;
    this.#rows = new Map(plan.order.map((row, i) => [row, plan.first + i]));
    this.#sheets = book.entries.map((e) => e.name.toLowerCase());
    for (const t of book.tables)
      if (this.isOurs(t.sheet) && this.#isAmong(t.range)) this.#wide.add(t.name.toLowerCase());
    // Two names of two sheets can be spelt alike, and then nobody knows here which of them a formula means.
    const other = new Set<string>();
    for (const { name, scope, text } of names)
      (this.reads(text, scope) ? this.#wide : other).add(name.toLowerCase());
    for (const name of other) this.#wide.delete(name);
  }
  isOurs(sheet: string): boolean {
    return sheet.toLowerCase() === this.#plan.sheet.toLowerCase();
  }
  /** Whether a reference to one or more sheets, as it is written, holds ours. */
  #holdsOurs(on: string): boolean {
    if (!on.includes(':')) return this.isOurs(on);
    const [from = -1, to = -1] = on.split(':').map((name) => this.#sheets.indexOf(name));
    const own = this.#sheets.indexOf(this.#plan.sheet.toLowerCase());
    return from >= 0 && to >= 0 && own >= Math.min(from, to) && own <= Math.max(from, to);
  }
  /** Nothing for a row that is gone. */
  row(sheet: string, row: number): number | undefined {
    const { first, last, gone } = this.#plan;
    if (!this.isOurs(sheet) || row < first) return row;
    return row > last ? row - gone.length : this.#rows.get(row);
  }
  #isAmong({ top, bottom }: { top: number; bottom: number }): boolean {
    return top <= this.#plan.last && bottom >= this.#plan.first;
  }
  /** Whether a text names rows of data, whichever. */
  reads(text: string, sheet: string): boolean {
    for (const p of placesIn(text, sheet))
      if (this.#holdsOurs(p.sheet) && this.#isAmong(p.range)) return true;
    return [...text.matchAll(WORDS)].some((m) => this.#wide.has(m.groups?.['word']?.toLowerCase() ?? ''));
  }

  /** Whether the stored result of a formula may be another one now. `own`: its row, where that is one of data. */
  isOpen(text: string, sheet: string, own: number | null, isMoved: boolean): boolean {
    if (isMoved && BY_PLACE.test(text)) return true;
    const others = text.replaceAll(PIECES, (...found) => {
      const { sheet: named, cells } = found.at(-1) as { sheet?: string; cells?: string };
      const range = parseRange(cells?.replaceAll('$', '') ?? '');
      const isOwn = own !== null && this.isOurs(sheetOf(named, sheet)) && range?.top === own;
      return isOwn && range.bottom === own ? '0' : found[0];
    });
    if (!this.reads(others, sheet)) return false;
    // The same figures in another order come to the same.
    return this.#plan.gone.length > 0 || plainCall(text) === null;
  }

  /** The formula as it has to stand in the new file. It fails for one that names some of the rows and not all. */
  text(text: string, sheet: string, written: Written, where: string): string {
    return text.replaceAll(PIECES, (...found) => {
      const all = found[0];
      const { sheet: named, cells } = found.at(-1) as { sheet?: string; cells?: string };
      const on = sheetOf(named, sheet);
      const range = parseRange(cells?.replaceAll('$', '') ?? '');
      if (cells === undefined || range === null) return all;
      if (!this.#holdsOurs(on)) return all;
      const next = this.#ends(cells, range, this.isOurs(sheet), written, where);
      if (next !== cells && on.includes(':'))
        throw failed(`${rangeText(range)} in ${where} names the same cells of several sheets`);
      // A sheet can have a number in its name.
      return `${named === undefined ? '' : `${named}!`}${next}`;
    });
  }
  #ends(cells: string, range: Range, isHere: boolean, written: Written, where: string): string {
    const { first, last, gone } = this.#plan;
    const isFast = [...cells.matchAll(/(\$?)\d+/g)].map((m) => m[1] === '$');
    const isRelative = isFast.every((x) => !x);
    const by = (rows: number): string => cells.replaceAll(/\d+/g, (row) => String(Number(row) + rows));
    const other = (): Error =>
      failed(`${rangeText(range)} in ${where} looks at rows that have changed places`);
    const isOne = (row: number): boolean => range.top === row && range.bottom === row;
    if (written.is === 'cell' && written.row !== null && this.#isAmong(range)) {
      if (isRelative && isOne(written.row)) return by((this.#rows.get(written.row) ?? NaN) - written.row);
      if (!isFast.every(Boolean)) throw other();
    }
    if (written.is === 'column' && isHere && isRelative && isOne(written.row)) return cells;
    if (written.is === 'rule' && !isFast.every(Boolean)) {
      const up = (row: number): number => (isHere && row > last ? -gone.length : 0);
      const top = Math.min(...written.areas.map((a) => a.top));
      const height = Math.max(...written.areas.map((a) => a.bottom)) - top;
      if (isHere && isRelative && isOne(top)) return by(up(top));
      if (written.areas.some((a) => up(a.top) !== up(top))) throw other();
      if (range.top > last && up(top) === -gone.length) return by(up(top));
      if (range.bottom + height < first && up(top) === 0) return cells;
      throw other();
    }
    const rows = areaAfter(this.#plan, range);
    if (rows === null) throw failed(`${rangeText(range)} in ${where} names some of the rows, and not all`);
    const isChanged = rows[0] !== range.top || rows[1] !== range.bottom;
    if ((written.is === 'name' || written.is === 'column') && !isFast.every(Boolean))
      if (isChanged || this.#isAmong(range)) throw other();
    return cells.replaceAll(/\d+/g, (row) => String(Number(row) === range.top ? rows[0] : rows[1]));
  }
}
