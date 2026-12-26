import { LIMITS } from './limits.ts';

/** Rows and columns count from 1, and both ends belong to it. */
export interface Range {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export function letterOf(column: number): string {
  let out = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}
/** 0 for what is no column. */
export function columnOf(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    const c = letters.charCodeAt(i) & ~32;
    if (c < 65 || c > 90 || i > 2) return 0;
    n = n * 26 + c - 64;
  }
  return n <= LIMITS.columns ? n : 0;
}
export const refOf = (row: number, column: number): string => `${letterOf(column)}${row}`;

const ONE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/;
export function parseRef(text: string): { row: number; column: number } | null {
  const m = ONE.exec(text);
  if (m === null) return null;
  const [row, column] = [Number(m[2]), columnOf(m[1] ?? '')];
  return column === 0 || row > LIMITS.rows ? null : { row, column };
}

export const rangeText = (r: Range): string =>
  r.top === r.bottom && r.left === r.right
    ? refOf(r.top, r.left)
    : `${refOf(r.top, r.left)}:${refOf(r.bottom, r.right)}`;

/** `B2:D9`, `B2`, `B:D` or `2:9`, with or without `$`. */
export function parseRange(text: string): Range | null {
  const [a = '', b = a, ...more] = text.split(':');
  if (more.length > 0) return null;
  const [from, to] = [parseRef(a), parseRef(b)];
  if (from !== null && to !== null)
    return {
      ...{ top: Math.min(from.row, to.row), bottom: Math.max(from.row, to.row) },
      ...{ left: Math.min(from.column, to.column), right: Math.max(from.column, to.column) },
    };
  if (a === b && !text.includes(':')) return null;
  const [x, y] = [a, b].map((s) => s.replace(/^\$/, '')) as [string, string];
  const [left, right] = [columnOf(x), columnOf(y)];
  if (x !== '' && y !== '' && left > 0 && right > 0)
    return { top: 1, bottom: LIMITS.rows, left: Math.min(left, right), right: Math.max(left, right) };
  const [top, bottom] = [Number(x), Number(y)];
  return /^\d{1,7}$/.test(x) &&
    /^\d{1,7}$/.test(y) &&
    top > 0 &&
    bottom > 0 &&
    Math.max(top, bottom) <= LIMITS.rows
    ? { top: Math.min(top, bottom), bottom: Math.max(top, bottom), left: 1, right: LIMITS.columns }
    : null;
}

export const isIn = (r: Range, row: number, column: number): boolean =>
  row >= r.top && row <= r.bottom && column >= r.left && column <= r.right;
export const cellsOf = (r: Range): number => (r.bottom - r.top + 1) * (r.right - r.left + 1);
export const overlap = (a: Range, b: Range): Range | null => {
  const r = {
    ...{ top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) },
    ...{ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right) },
  };
  return r.top <= r.bottom && r.left <= r.right ? r : null;
};
/** `Data!A1:B2`, with the marks that a name with a space or a sign needs. */
export const placeText = (sheet: string, range: string): string =>
  `${/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(sheet) ? sheet : `'${sheet.replaceAll("'", "''")}'`}!${range}`;

/** The other way round. Null for a text without a sheet. */
export function parsePlace(text: string): { sheet: string; range: string } | null {
  const m = /^(?:'((?:[^']|'')+)'|([^'!]+))!([^!]+)$/.exec(text);
  return m === null ? null : { sheet: (m[1] ?? m[2] ?? '').replaceAll("''", "'"), range: m[3] ?? '' };
}
