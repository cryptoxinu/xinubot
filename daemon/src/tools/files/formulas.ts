import { handsOn, plainNameOf, readsWhatItNames } from '../../documents/patch/functions.ts';
import { gains } from './gains.ts';

/** A first line that names another sign between the cells, for one spreadsheet program. */
const OWN_SIGN = /^[\s"]*sep=/i;

/**
 * Whether a cell of the new table is a formula, or part of one, that the old table did not have. Each table is read once
 * from end to end, as a stranger may have made it to be slow.
 */
export function gainsFormula(was: string, is: string): boolean {
  const [before, now] = [plainSigns(was), plainSigns(is)];
  return OWN_SIGN.test(now) || gains(formulas(before), formulas(now));
}

/**
 * Whether a formula of a new table names a program, or a function that can hand its values on: known are those that read
 * nothing but what they name, and any other counts.
 */
export function formulasReachOut(table: string): boolean {
  if (OWN_SIGN.test(plainSigns(table))) return true;
  for (const formula of formulas(plainSigns(table))) {
    if (formula.includes('|')) return true;
    for (const [, name = ''] of formula.matchAll(/([A-Za-z_][\w.]*)\(/g)) {
      const plain = plainNameOf(name);
      if (!readsWhatItNames(plain) || handsOn(plain)) return true;
    }
  }
  return false;
}

/** The wide signs of Asian keyboards count as the plain ones. */
const plainSigns = (table: string): string => (/^[\0-\x7f]*$/.test(table) ? table : table.normalize('NFKC'));

const [TAB, LINE, RETURN, SPACE] = [9, 10, 13, 32];
const [QUOTE, APOSTROPHE, COMMA, SEMICOLON] = [34, 39, 44, 59];
const [OPEN, CLOSE] = [40, 41];
const [PLUS, MINUS] = [43, 45];
const LAST_ASCII = 0x7f;
const isLineEnd = (c: number): boolean => c === LINE || c === RETURN;
const isBetween = (c: number): boolean => c === COMMA || c === SEMICOLON || c === TAB;
/** The signs that end a cell, by their code: looked up, as this is asked of every sign of a table. */
const ENDS = Uint8Array.from({ length: LAST_ASCII }, (_, c) => Number(isBetween(c) || isLineEnd(c)));
const endsCell = (c: number): boolean => c < LAST_ASCII && ENDS[c] === 1;
/** What stands before a cell and is not its first sign. */
const isBlank = (table: string, at: number, c: number): boolean =>
  c <= SPACE || c === QUOTE || c === APOSTROPHE || (c >= LAST_ASCII && /[\s\p{C}]/u.test(table.charAt(at)));
/** The signs that a formula begins with: = + - @ */
const BEGINS = new Set([61, 43, 45, 64]);
/** A number, a price or the number of a telephone: whatever a program makes of it, it is a number. */
const NUMBER = /^[+-]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:e[+-]?\d+)?$/i;
const FIGURES = /^[+-][\d\s()\-/.,%€$]*$/;
/** A longer cell is no number that anybody reads. */
const MAX_NUMBER = 100;

/**
 * Each formula, to its end. Programs disagree about where a cell ends, so a comma, a semicolon, a tab and a line all end
 * one, inside quotes too. A program that cuts a table at semicolons reads the comma in a formula as a part of it, so a
 * formula goes on to the next sign of the kind before it. Where its end is in doubt, it goes on to the end of the row.
 */
function* formulas(table: string): Generator<string> {
  const { length } = table;
  // The end of the row: the next line end outside quotes.
  let rowEnd = -1;
  let isQuoted = false;
  /** The sign before the cell; 0 at the start of a line, where any of them may be the one between cells. */
  let sign = 0;
  for (let at = 0; at < length;) {
    let c = table.charCodeAt(at);
    while (at < length && !endsCell(c) && isBlank(table, at, c)) c = table.charCodeAt(++at);
    if (at >= length) return;
    const start = at;
    while (at < length && c !== QUOTE && !endsCell(c)) c = table.charCodeAt(++at);
    if (at > start && BEGINS.has(table.charCodeAt(start)) && !isNumber(table, start, at)) {
      const end = endOf(table, start, sign);
      if (end !== null) yield table.slice(start, end);
      else {
        for (; rowEnd < length && (rowEnd < start || isQuoted || !isLineEnd(table.charCodeAt(rowEnd)));) {
          rowEnd += 1;
          if (table.charCodeAt(rowEnd) === QUOTE) isQuoted = !isQuoted;
        }
        yield table.slice(start, rowEnd);
        // One text for the row: what stands behind this formula is in it already, so nothing there is read again.
        at = rowEnd;
        c = LINE;
      }
    }
    // The rest of a cell with a quote in it.
    while (at < length && !endsCell(c)) c = table.charCodeAt(++at);
    sign = isLineEnd(c) ? 0 : c;
    at += 1;
  }
}

function isNumber(table: string, start: number, end: number): boolean {
  const first = table.charCodeAt(start);
  if ((first !== PLUS && first !== MINUS) || end - start > MAX_NUMBER) return false;
  // Behind the quote that ends a cell nothing follows. Anything else belongs to it.
  let at = end;
  while (at < table.length && (table.charCodeAt(at) === QUOTE || table.charCodeAt(at) === SPACE)) at += 1;
  if (at - end > MAX_NUMBER) return false;
  const c = table.charCodeAt(at);
  if (at < table.length && !endsCell(c)) return false;
  return isFigure(table.slice(start, end));
}
/** Whether a text is figures alone, as `-4.50`, `+44 20 7946 0001` or a lone `-`: no program makes a formula of it. */
export function isFigure(text: string): boolean {
  const cell = text.trim();
  return cell.length <= MAX_NUMBER && (NUMBER.test(cell) || FIGURES.test(cell));
}
/** Whether a spreadsheet that opens a text file would take this cell for a formula and run it. */
export const isRun = (cell: string): boolean => /^[=+\-@\t\r]/.test(cell) && !isFigure(cell);

/** Where the formula ends, or null when that is in doubt: at the start of a line, with quotes or an open bracket. */
function endOf(table: string, start: number, sign: number): number | null {
  if (sign === 0) return null;
  let depth = 0;
  for (let at = start; at < table.length; at += 1) {
    const c = table.charCodeAt(at);
    if (c === QUOTE) return null;
    if (c === OPEN) depth += 1;
    else if (c === CLOSE) depth -= 1;
    else if (isLineEnd(c)) return at;
    else if (c === sign) return depth === 0 ? at : null;
  }
  return table.length;
}
