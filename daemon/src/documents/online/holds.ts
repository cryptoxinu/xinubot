import { createHash } from 'node:crypto';
import type { Holds } from '../../connections/files/steps.ts';
import { format, parse } from '../decimal.ts';
import { instantOf } from '../dates.ts';
import { digitsOf } from '../digits.ts';
import { wrong } from '../limits.ts';
import type { CellValue } from '../types.ts';

const DAY_MS = 86_400_000;
/** The number of January 1, 1970: services count days from December 30, 1899. */
const FIRST_DAY = 25_569;
/** A text of a cell at Google, in characters. */
const LONGEST = 50_000;
// eslint-disable-next-line no-control-regex -- signs that no cell shows
const NO_TEXT = /[\0-\x08\x0b\x0c\x0e-\x1f]/;

/** A number as both services keep it, so that what was read, what is sent and what is read again are one text. */
export function numberOf(n: number): Holds {
  const known = parse(String(n));
  return `n:${known === null ? String(n) : format(known)}`;
}
export const dayOf = (moment: { date: string } | { datetime: string }): number =>
  Number((instantOf(moment) / DAY_MS + FIRST_DAY).toPrecision(15));

/** What a new value is, once it is one that a sheet keeps as it is. */
export function holdsOf(value: CellValue, ref: string): Holds {
  if (value === null || value === '') return '';
  if (typeof value === 'boolean') return `b:${String(value)}`;
  if (typeof value === 'string') {
    if (value.length > LONGEST || NO_TEXT.test(value) || !value.isWellFormed())
      throw wrong(`the new text of ${ref} is longer than a cell can hold or has signs that no cell can hold`);
    return `s:${value}`;
  }
  if ('n' in value) return numberOf(Number(digitsOf(value.n, ref)));
  const day = dayOf(value);
  if (Number.isNaN(day)) throw wrong(`${ref}: there is no such day or time`);
  return numberOf(day);
}

/** A sheet of a workbook has a name and no number, so its name gives one. It is the same as long as the name is. */
export const idOf = (name: string): number =>
  parseInt(createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 12), 16);
