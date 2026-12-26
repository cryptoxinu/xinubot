import { dateText } from '../../documents/dates.ts';
import { isPlaceholder } from '../../documents/asides.ts';
import { type Decimal, format, parse } from '../../documents/decimal.ts';
import { currencyOf } from '../../documents/formats.ts';
import { numberText } from '../../documents/numbers.ts';
import type { WholeCell } from '../../documents/query/whole.ts';
import { digitsOf, isCurrency } from '../../trackers/values.ts';

/** A cell of an export: what it holds, null for nothing, `bad` for what cannot be read in one way. */
export type Read<T> = T | null | 'bad';
export interface Figure {
  size: Decimal;
  /** What the cell or its column says it counts. */
  currency?: string;
}
export interface Amount {
  minor: number;
  currency: string;
}

const isSure = (c: WholeCell): boolean => c.status === 'ok' || c.status === 'cached';
export const textIn = (c: WholeCell | undefined): string =>
  c === undefined ? '' : (typeof c.value === 'string' ? c.value : c.shown).replaceAll(/\s+/g, ' ').trim();
const isBlank = (c: WholeCell | undefined): boolean =>
  c === undefined || (isSure(c) && (textIn(c) === '' || isPlaceholder(textIn(c))));

const codeOf = (unit: string | undefined): string | undefined => {
  const code = currencyOf(unit ?? '') ?? '';
  return isCurrency(code) ? code : undefined;
};
/** The currency that a cell names, by its code or its sign. A plain dollar is that of many countries. */
export const currencyIn = (c: WholeCell | undefined): string | undefined => codeOf(textIn(c));

export type Mark = '.' | ',';
/** The sign before the decimals in a whole file, as its unmistakable numbers show it. Null when none or both do. */
export function markOf(cells: Iterable<WholeCell | undefined>): Mark | null {
  const found = new Set<Mark>();
  for (const c of cells) {
    const n = c === undefined ? null : numberText(c.shown);
    if (n === null || (n.point === null) === (n.comma === null)) continue;
    found.add(n.point === null ? ',' : '.');
  }
  const [mark = null] = found;
  return found.size === 1 ? mark : null;
}

/** `mark`: how the file writes its decimals. `1.200` is read by it, and by nothing else. */
export function figureIn(c: WholeCell | undefined, mark: Mark | null = null): Read<Figure> {
  if (c === undefined || isBlank(c)) return null;
  if (!isSure(c) || c.unit === '%') return 'bad';
  const { value } = c;
  const said = typeof value === 'string' ? numberText(value) : null;
  const all =
    typeof value === 'object' && value !== null && 'n' in value
      ? [value.n]
      : said === null || said.percent === true
        ? []
        : mark === null
          ? [said.point, said.comma]
          : [mark === '.' ? said.point : said.comma];
  const sizes = new Map(
    all.flatMap((d) => (d === null ? [] : [parse(d)])).flatMap((d) => (d === null ? [] : [[format(d), d]])),
  );
  const [size] = sizes.values();
  if (size === undefined || sizes.size !== 1) return 'bad';
  const currency = codeOf(c.unit) ?? codeOf(said?.unit);
  return { size, ...(currency === undefined ? {} : { currency }) };
}

/** Which comes first in a day that is written with three numbers. */
export type Order = 'dmy' | 'mdy';
/** A day, or `open`: the text is one day or another, by an order that the file has yet to show. */
export function dayIn(c: WholeCell | undefined, order: Order | null = null): Read<string> {
  if (c === undefined || isBlank(c)) return null;
  if (!isSure(c)) return 'bad';
  const { value } = c;
  if (typeof value === 'object' && value !== null) {
    if ('date' in value) return value.date;
    return 'datetime' in value ? value.datetime.slice(0, 10) : 'bad';
  }
  return typeof value === 'string' ? (dayOfText(value, order) ?? 'bad') : 'bad';
}
/** The day that a text says. Between points the day stands first, as in 2.4.24. Null when it says none, `open` as above. */
export function dayOfText(text: string, order: Order | null = null): string | null {
  const said = dateText(text.trim());
  if (said === null) return null;
  if (/^\d{1,2}\.\d{1,2}\.\d{2}(?:\d{2})?$/.test(text.trim())) return said.days.dmy ?? null;
  const both = bothWays(text);
  if (both === null) {
    const [day, ...others] = new Set(Object.values(said.days));
    return day === undefined || others.length > 0 || said.isShort === true ? null : day;
  }
  if (both.dmy === both.mdy) return both.dmy ?? null;
  return order === null ? 'open' : (both[order] ?? null);
}

/** `05/04/2024` and `5-4-24`, with a time behind it or without: the day in each order, where there is one. */
const NUMBERS = /^\d{1,2}([/-])\d{1,2}\1(?:\d{2}|\d{4})(?:[T ,].*)?$/;
export function bothWays(text: string): Partial<Record<Order, string>> | null {
  const said = NUMBERS.test(text.trim()) ? dateText(text.trim()) : null;
  if (said === null) return null;
  const { dmy, mdy } = said.days;
  return { ...(dmy === undefined ? {} : { dmy }), ...(mdy === undefined ? {} : { mdy }) };
}

/** In the smallest unit of its currency. Null when it has parts of that. */
export function minorOf({ c, e }: Decimal, currency: string): number | null {
  const n = Number(format({ c: c * 10n ** BigInt(digitsOf(currency)), e }));
  return Number.isSafeInteger(n) ? n : null;
}
