import { type Range, columnOf, letterOf, overlap, parseRange } from '../refs.ts';
import { LIMITS } from '../limits.ts';

/** What no letter, digit, bracket or mark of a sheet touches. */
const [BEFORE, AFTER] = [String.raw`(?<![\p{L}\p{N}_.$\]])`, String.raw`(?![\p{L}\p{N}_.(!$[])`];
/** A text, a name of a sheet in quotes, something in brackets, or a reference: `A1`, `A:B`, `1:3`. */
const PIECES = new RegExp(
  [
    ...[String.raw`"(?:[^"]|"")*"`, String.raw`'(?:[^']|'')*'`, String.raw`\[[^\]]*\]`],
    String.raw`${BEFORE}\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}${AFTER}`,
    String.raw`${BEFORE}\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}${AFTER}`,
    String.raw`${BEFORE}\$?[1-9]\d{0,6}:\$?[1-9]\d{0,6}${AFTER}`,
  ].join('|'),
  'gu',
);
const END = /^(\$?)([A-Za-z]{0,3})(\$?)(\d{0,7})$/;

/** One end of a reference, some cells further. Null for a place outside the sheet or a word that is no column. */
function movedEnd(text: string, rows: number, columns: number): string | null {
  const [, a = '', letters = '', b = '', digits = ''] = END.exec(text) ?? [];
  let out = '';
  if (letters !== '') {
    const column = columnOf(letters) + (a === '$' ? 0 : columns);
    if (columnOf(letters) === 0) return null;
    if (column < 1 || column > LIMITS.columns) return '#REF!';
    out = `${a}${letterOf(column)}`;
  }
  if (digits === '') return out;
  // The mark before a row that stands alone is the first one.
  const mark = letters === '' ? a : b;
  const row = Number(digits) + (mark === '$' ? 0 : rows);
  return row < 1 || row > LIMITS.rows ? '#REF!' : `${out}${mark}${row}`;
}
/** The text of a shared formula as it reads some cells further down or to the right. */
export function moved(formula: string, rows: number, columns: number): string {
  if (rows === 0 && columns === 0) return formula;
  return formula.replaceAll(PIECES, (all) => {
    if (/^["'[]/.test(all)) return all;
    const ends = all.split(':').map((end) => movedEnd(end, rows, columns));
    if (ends.includes(null)) return all;
    return ends.includes('#REF!') ? '#REF!' : ends.join(':');
  });
}
/** What a formula makes of the place at which it stands. */
export const BY_PLACE = /\b(?:ROW|CELL)\s*\(/i;
/** Names of columns in brackets move by rules of their own, which are not known here. */
export const isMovable = (formula: string): boolean => !formula.includes('[');

export type PlainFn = 'SUM' | 'AVERAGE' | 'COUNT' | 'MIN' | 'MAX';
export type Area =
  { sheet: string | null; range: Range } | { table: string; column: string } | { number: string };

const CALL = /^\+?(SUM|AVERAGE|COUNT|MIN|MAX)\(([^()]*)\)$/i;
const AREA =
  /^(?:(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!)?(\$?[A-Za-z]{0,3}\$?\d{0,7}(?::\$?[A-Za-z]{0,3}\$?\d{0,7})?)$/u;
const COLUMN = /^([\p{L}_][\p{L}\p{N}_.]*)\[([^\][#@']+)\]$/u;

/** A formula that only adds, counts or compares ranges of the same workbook. Null for every other. */
export function plainCall(formula: string): { fn: PlainFn; areas: Area[] } | null {
  const m = CALL.exec(formula.trim());
  if (m === null) return null;
  const areas: Area[] = [];
  for (const piece of argumentsOf(m[2] ?? '')) {
    const text = piece.trim();
    const column = COLUMN.exec(text);
    const area = AREA.exec(text);
    const range = area === null ? null : parseRange(area[3] ?? '');
    if (/^-?\d+(?:\.\d+)?$/.test(text)) areas.push({ number: text });
    else if (column !== null) areas.push({ table: column[1] ?? '', column: column[2] ?? '' });
    else if (area !== null && range !== null)
      areas.push({ sheet: area[1]?.replaceAll("''", "'") ?? area[2] ?? null, range });
    else return null;
  }
  return areas.length === 0 ? null : { fn: (m[1] ?? '').toUpperCase() as PlainFn, areas };
}

/** Parted by commas, but not by one in the name of a sheet. */
const argumentsOf = (text: string): string[] => text.match(/(?:'(?:[^']|'')*'|\[[^\]]*\]|[^,'[])+/g) ?? [];

interface OwnCell {
  sheet: string;
  row: number;
  column: number;
  /** The name of its column, for a table that is added up by names. */
  name: string;
  /** The rows of data of its table. */
  body: Range;
}
const SUBTOTAL = /^\+?SUBTOTAL\(\s*\d{1,3}\s*,(.*)\)$/i;
const ADDS = /\b(?:(?:SUM|AVERAGE|COUNT|MIN|MAX)(?:IFS?)?|SUMPRODUCT|DSUM|SUBTOTAL|AGGREGATE|COUNTA)\(/i;
const RANGES =
  /(?:(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!)?(?<![\p{L}\p{N}_.$])\$?([A-Za-z]{1,3})\$?(\d{1,7}):\$?([A-Za-z]{1,3})\$?(\d{1,7})(?![\p{L}\p{N}_.(!])/gu;
const SUM_OF_CELLS = /^\+?\$?[A-Za-z]{1,3}\$?\d{1,7}(?:\s*\+\s*\$?[A-Za-z]{1,3}\$?\d{1,7})+$/;

/**
 * Whether a formula adds up other rows of its own column, as a total does. `B2*C2` is a figure of its own row.
 * `perhaps`: it adds something that only the app knows, as a name for a range.
 */
export function addsOwnColumn(formula: string, own: OwnCell): boolean | 'perhaps' {
  const inside = SUBTOTAL.exec(formula.trim())?.[1];
  const cells = SUM_OF_CELLS.test(formula.trim()) ? formula.replaceAll('+', ',').replace(/^,/, '') : null;
  const call = plainCall(inside !== undefined || cells !== null ? `SUM(${inside ?? cells})` : formula);
  const rows = new Set<number>();
  let areas: { sheet: string | null; range: Range }[] = [];
  if (call !== null) {
    if (call.areas.some((a) => 'table' in a && a.column.toLowerCase() === own.name.toLowerCase()))
      return true;
    areas = call.areas.filter((a) => 'range' in a);
  } else if (ADDS.test(formula))
    areas = [...formula.matchAll(RANGES)].flatMap((m) => {
      const range = parseRange(m[0].slice(m[0].lastIndexOf('!') + 1).replaceAll('$', ''));
      return range === null ? [] : [{ sheet: m[1]?.replaceAll("''", "'") ?? m[2] ?? null, range }];
    });
  for (const { sheet, range } of areas) {
    const r = range.left === own.column && range.right === own.column ? overlap(range, own.body) : null;
    if ((sheet !== null && sheet.toLowerCase() !== own.sheet.toLowerCase()) || r === null) continue;
    for (let row = r.top; row <= r.bottom && rows.size < 2; row++) if (row !== own.row) rows.add(row);
  }
  if (rows.size > (inside === undefined ? 1 : 0)) return true;
  return areas.length === 0 && ADDS.test(formula) && 'perhaps';
}
