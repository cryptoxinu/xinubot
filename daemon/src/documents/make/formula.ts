import { wrong } from '../limits.ts';
import { Unbounded, holds, placed, references } from '../patch/references.ts';
import { checkText } from '../patch/workbook.ts';
import { refOf } from '../refs.ts';

/**
 * Functions that read nothing but what a formula names in this file, and that every spreadsheet knows, with the fewest
 * and the most values that each one takes. Excel calls a file damaged that has one with too few.
 */
const FUNCTIONS: Readonly<Record<string, readonly [least: number, most: number]>> = {
  ...{ ABS: [1, 1], AND: [1, 255], AVERAGE: [1, 255], AVERAGEIF: [2, 3], AVERAGEIFS: [3, 255] },
  ...{ CEILING: [2, 2], COLUMNS: [1, 1], CONCATENATE: [1, 255], COUNT: [1, 255], COUNTA: [1, 255] },
  ...{ COUNTBLANK: [1, 1], COUNTIF: [2, 2], COUNTIFS: [2, 255], DATE: [3, 3], DATEDIF: [3, 3], DAY: [1, 1] },
  ...{ EDATE: [2, 2], EOMONTH: [2, 2], EXP: [1, 1], FIND: [2, 3], FLOOR: [2, 2], FV: [3, 5] },
  ...{ HLOOKUP: [3, 4], HOUR: [1, 1], IF: [2, 3], IFERROR: [2, 2], INDEX: [2, 4], INT: [1, 1], IRR: [1, 2] },
  ...{ ISBLANK: [1, 1], ISERROR: [1, 1], ISNUMBER: [1, 1], ISTEXT: [1, 1], LARGE: [2, 2], LEFT: [1, 2] },
  ...{ LEN: [1, 1], LN: [1, 1], LOG: [1, 2], LOWER: [1, 1], MATCH: [2, 3], MAX: [1, 255], MEDIAN: [1, 255] },
  ...{ MID: [3, 3], MIN: [1, 255], MINUTE: [1, 1], MOD: [2, 2], MONTH: [1, 1], NETWORKDAYS: [2, 3] },
  ...{ NOT: [1, 1], NPER: [3, 5], NPV: [2, 255], OR: [1, 255], PMT: [3, 5], POWER: [2, 2] },
  ...{ PRODUCT: [1, 255], PROPER: [1, 1], PV: [3, 5], RANK: [2, 3], RATE: [3, 6], RIGHT: [1, 2] },
  ...{ ROUND: [2, 2], ROUNDDOWN: [2, 2], ROUNDUP: [2, 2], ROWS: [1, 1], SEARCH: [2, 3], SIGN: [1, 1] },
  ...{ SMALL: [2, 2], SQRT: [1, 1], STDEV: [1, 255], SUBSTITUTE: [3, 4], SUBTOTAL: [2, 255], SUM: [1, 255] },
  ...{ SUMIF: [2, 3], SUMIFS: [3, 255], SUMPRODUCT: [1, 255], TEXT: [2, 2], TIME: [3, 3], TRIM: [1, 1] },
  ...{ TRUNC: [1, 2], UPPER: [1, 1], VALUE: [1, 1], VAR: [1, 255], VLOOKUP: [3, 4], WEEKDAY: [1, 2] },
  ...{ WORKDAY: [2, 3], YEAR: [1, 1], YEARFRAC: [2, 3] },
};
/** Those that take a condition for each range, with the values that stand before the first pair. */
const PAIRED: Readonly<Record<string, number>> = { COUNTIFS: 0, SUMIFS: 1, AVERAGEIFS: 1 };
const LONGEST = 4_000;
const DEEPEST = 60;

const CELL = String.raw`\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}`;
const COLUMN = String.raw`\$?[A-Za-z]{1,3}`;
const TOKEN = new RegExp(
  [
    String.raw`\s*(?:(?<text>"(?:[^"]|"")*")`,
    String.raw`(?<cells>(?:(?:'(?:[^'[\]]|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?:${CELL}(?::${CELL})?|${COLUMN}:${COLUMN})(?![\p{L}\p{N}_.(!]))`,
    String.raw`(?<call>[A-Za-z][A-Za-z\d.]*)\s*\(`,
    String.raw`(?<bool>TRUE|FALSE)(?![\p{L}\p{N}_.(!])`,
    String.raw`(?<number>(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?![\p{L}\p{N}_.!])`,
    String.raw`(?<sign><>|<=|>=|[-+*\/^&=<>%(),]))\s*`,
  ].join('|'),
  'uy',
);
const BETWEEN = new Set(['+', '-', '*', '/', '^', '&', '=', '<>', '<=', '>=', '<', '>']);

/** Reads a formula from left to right as a spreadsheet does, and stops at the first thing that is out of place. */
class Reading {
  readonly #formula: string;
  #at = 0;
  #now: Record<string, string | undefined> = {};
  #depth = 0;

  constructor(formula: string) {
    this.#formula = formula;
    this.#next();
  }
  whole(): void {
    this.#value();
    if (this.#now['end'] === undefined) throw this.#odd();
  }

  #next(): void {
    if (this.#at >= this.#formula.length) {
      this.#now = { end: '' };
      return;
    }
    TOKEN.lastIndex = this.#at;
    const found = TOKEN.exec(this.#formula);
    if (found === null) throw this.#odd();
    this.#at = TOKEN.lastIndex;
    this.#now = found.groups ?? {};
  }
  #odd(): Error {
    const rest = this.#formula.slice(Math.max(0, this.#at - 1), this.#at + 20);
    const hint = rest.includes(';') ? '. Values are parted by a comma' : '';
    return wrong(`it does not read as a formula near "${rest}"${hint}`);
  }
  #is(sign: string): boolean {
    return this.#now['sign'] === sign;
  }

  #value(): void {
    if (++this.#depth > DEEPEST) throw wrong('it is nested too deep');
    this.#one();
    while (BETWEEN.has(this.#now['sign'] ?? '')) {
      this.#next();
      this.#one();
    }
    this.#depth--;
  }
  #one(): void {
    while (this.#is('-') || this.#is('+')) this.#next();
    const { text, cells, bool, number, call } = this.#now;
    if (call !== undefined) this.#call(call.toUpperCase());
    else if (this.#is('(')) {
      this.#next();
      this.#value();
      this.#close();
    } else if (text ?? cells ?? bool ?? number) this.#next();
    else throw this.#odd();
    while (this.#is('%')) this.#next();
  }
  #close(): void {
    if (!this.#is(')')) throw this.#now['end'] === undefined ? this.#odd() : wrong('a bracket is not closed');
    this.#next();
  }
  #call(name: string): void {
    const range = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
    if (range === undefined) throw wrong(`${name} is not among the functions that a new file may use`);
    this.#next();
    let count = 0;
    while (!this.#is(')')) {
      // A place may stay empty, as in `ROUND(A2,)`.
      if (!this.#is(',')) this.#value();
      count++;
      if (!this.#is(',')) break;
      this.#next();
      if (this.#is(')')) count++;
    }
    this.#close();
    const [least, most] = range;
    if (count < least || count > most)
      throw wrong(
        `${name} takes ${least === most ? least : `${least} to ${most}`} values, and ${count} are given`,
      );
    if (Object.hasOwn(PAIRED, name) && (count - (PAIRED[name] ?? 0)) % 2 !== 0)
      throw wrong(`${name} takes a condition for each range, and one of the two is missing`);
  }
}

/** A formula of a new file without its `=`: only reviewed functions, and cells of this file alone (L45, rule 24). */
export function checkFormula(
  text: string,
  o: { sheet: number; row: number; column: number; sheets: readonly { name: string }[] },
): string {
  const formula = text.trim().replace(/^=/, '').trim();
  const { sheet, row, column, sheets } = o;
  const at = `${sheets[sheet]?.name ?? ''}!${refOf(row, column)}`;
  if (formula === '' || formula.length > LONGEST) throw wrong(`${at}: the formula is empty or too long`);
  checkText(formula, at);
  try {
    new Reading(formula).whole();
  } catch (e) {
    throw wrong(`${at}: ${e instanceof Error ? e.message : ''}`);
  }
  const known = { sheets: sheets.map((s) => s.name.toLowerCase()), names: new Map(), tables: new Map() };
  try {
    const areas = references(formula, sheet, known).map((r) => placed({ row, down: 0, along: 0 }, r));
    if (areas.includes(null)) throw wrong(`${at}: the formula names a cell beyond the edge of a sheet`);
    if (areas.some((area) => area !== null && holds(area, sheet, row, column)))
      throw wrong(`${at}: the formula reads its own cell`);
  } catch (e) {
    if (!(e instanceof Unbounded)) throw e;
    throw wrong(`${at}: the formula names something that is not in this file`);
  }
  return formula;
}
