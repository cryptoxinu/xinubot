import type { Json } from '@xinu/proto';

/**
 * How a view reads a number and a time out of a cell, and how it says them again. `Rules/Numbers.swift` in XinuKit does
 * the same, and `proto/vectors/views-v1.json` holds both to it.
 */
export interface Amount {
  n: number;
  unit: string;
}

export const CURRENCIES =
  'EUR|USD|GBP|CHF|SEK|NOK|DKK|PLN|JPY|CZK|HUF|RON|TRY|CAD|AUD|NZD|INR|CNY|BRL|MXN|ZAR';
const SIGNS = String.raw`(?:US|CA|AU|A|NZ|MX|R)?\$|[€£¥]`;

/** "1 200,50" and "1'200.50", "1,284.30", "1.284,30" and "2.350.000", "12.5" and "12,5". No group begins with a zero. */
export const NUMBER = [
  String.raw`[1-9]\d{0,2}(?:['’\u00a0\u2009\u202f ]\d{3})+(?:[.,]\d+)?`,
  String.raw`[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?`,
  String.raw`[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?`,
  String.raw`\d+(?:[.,]\d+)?`,
].join('|');
/** "€12", "EUR 300", "−6.2%", "300,- €", "300.– CHF". */
const AMOUNT = new RegExp(
  String.raw`^([+\-−–]?)\s?((?:${SIGNS}|(?:${CURRENCIES})(?=[\s\d+\-−–]))?)\s?([+\-−–]?)\s?(${NUMBER})(?:[.,][-–—]{1,2})?\s?([^\d\s,.;:]\D{0,19})?$`,
  'u',
);
/** What may stand before and behind an amount and is no part of it: "ca. 300 EUR", "300 EUR*". */
const ABOUT = /^(?:[~≈]|(?:ca|approx)\.|(?:ca|circa|about|approx|etwa|rund)(?=\s))\s?/i;
const STARS = /\s?[*†‡]+$/;
const SITE = String.raw`(?:[\p{L}\p{N}_:-]+\.)+\p{L}[\p{L}\p{N}:-]+|source not found`;
/** The mark of a source, as the bot writes it and as the view shows it: "[s3]", "(shop.example)". */
const SOURCE = new RegExp(
  String.raw`\s*(?:\[s\d+(?:[,;]\s?s\d+)*\]|\((?:${SITE})(?:, (?:${SITE}))*\))$`,
  'u',
);

/** Signs and ways to write one currency. "3 try" is no money. */
const SAME_UNIT: Record<string, string> = {
  ...{ '€': 'EUR', '£': 'GBP', euro: 'EUR', euros: 'EUR', Euro: 'EUR', Euros: 'EUR' },
  ...{ US$: 'USD', CA$: 'CAD', AU$: 'AUD', A$: 'AUD', NZ$: 'NZD', MX$: 'MXN', R$: 'BRL' },
};
const CODES: ReadonlySet<string> = new Set(CURRENCIES.split('|'));
const coded = (unit: string): string => {
  const code = unit.toUpperCase();
  if (CODES.has(code) && code !== 'TRY') return code;
  return unit.length > 1 && unit.endsWith('$') ? (SAME_UNIT[unit] ?? unit) : unit;
};
export const canonical = (unit: string): string => SAME_UNIT[unit] ?? coded(unit);

const CURRENCY = /^(?:[€$£¥]|kr|zł|Kč)$/;
/** Whether an amount in this unit is money: "EUR" is, "EUR/l" is a price of something else. */
export const isMoney = (unit: string): boolean => CURRENCY.test(unit) || CODES.has(canonical(unit));

/** The signs that several currencies share. */
const SHARED: Record<string, RegExp> = { $: /^[A-Z]{2}D\b/, '¥': /^(JPY|CNY)\b/, kr: /^(SEK|NOK|DKK)\b/ };
export const mayStandFor = (sign: string, code: string): boolean => SHARED[sign]?.test(code) === true;

/** The currency that a unit begins with, as "EUR per night" and "€ so far" do, else nothing. */
export const moneyIn = (unit: string): string => {
  const first = canonical(unit.trim().split(/[\s/]/, 1)[0] ?? '');
  return isMoney(first) ? first : '';
};
/** Whether both are money and cannot be one currency. "$" may be either of USD and CAD. */
export function isOtherMoney(a: string, b: string): boolean {
  const [x, y] = [moneyIn(a), moneyIn(b)];
  return x !== '' && y !== '' && x !== y && !mayStandFor(x, y) && !mayStandFor(y, x);
}

/** 12 digits, so that 0.1 + 0.2 is 0.3 in both languages. */
export const tidy = (n: number): number => Number(n.toPrecision(12));

/**
 * All of them together. What is left of 0.1 + 0.2 - 0.3 is dust and no amount, and how much of it there can be depends on
 * the size of the numbers: beside small ones a billionth is a real value.
 */
export function sumOf(list: readonly number[]): number {
  const all = list.reduce((a, b) => a + b, 0);
  const size = list.reduce((a, b) => a + Math.abs(b), 0);
  return Math.abs(all) <= size * list.length * Number.EPSILON ? 0 : tidy(all);
}

/** Beyond this a number has lost its units, and an app cannot count with it. */
export const MOST = 1e15;
export const holds = (n: number): boolean => Math.abs(n) <= MOST;

/** "1.450" is one thousand and some to one reader and one and a half to another. */
const EITHER_WAY = /^[1-9]\d{0,2}\.\d{3}$/;

/** The number of a text that `NUMBER` matches, or null where only the writer knows it: "1.450 km". Money has no third decimal. */
export function digits(text: string, unit = ''): number | null {
  const plain = text.replace(/['’\u00a0\u2009\u202f ]/g, '');
  if (plain !== text) return Number(plain.replace(',', '.'));
  if (EITHER_WAY.test(plain) && !isMoney(unit)) return unit === '%' ? Number(plain) : null;
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(plain))
    return Number(plain.replaceAll('.', '').replace(',', '.'));
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(plain)) return Number(plain.replaceAll(',', ''));
  return Number(plain.replace(',', '.'));
}

/** A number, or a text that is one number with its unit: "1,284.30 EUR", "−6.2%", "€12". */
export function amountOf(v: Json | undefined): Amount | null {
  if (typeof v === 'number') return holds(v) ? { n: v, unit: '' } : null;
  const parts = partsOf(v);
  if (parts === null) return null;
  const n = digits(parts.number, parts.unit);
  return n === null || !holds(n) ? null : { n: parts.minus ? -n : n, unit: parts.unit };
}

function partsOf(v: Json | undefined): { number: string; unit: string; minus: boolean } | null {
  if (typeof v !== 'string') return null;
  const text = withoutSource(v.trim()).replace(ABOUT, '').replace(STARS, '');
  const [, before = '', front = '', after = '', number = '', behind = ''] = AMOUNT.exec(text) ?? [];
  if (number === '' || (before !== '' && after !== '')) return null;
  const sign = before + after;
  return { number, unit: coded(front === '' ? behind.trim() : front), minus: sign !== '' && sign !== '+' };
}

export function withoutSource(text: string): string {
  let now = text;
  while (SOURCE.test(now)) now = now.replace(SOURCE, '');
  return now;
}

/** Whether a text holds a digit and is no number that can be read: "2 x 30 EUR". */
export const isUnread = (v: Json | undefined): boolean =>
  typeof v === 'string' && /[0-9]/.test(withoutSource(v)) && partsOf(v) === null;

/** Whether it is a number, or a text of one, that no view may hold. */
export function isTooLarge(v: Json | undefined): boolean {
  if (typeof v === 'number') return !holds(v);
  const parts = partsOf(v);
  return parts !== null && !holds(digits(parts.number, parts.unit) ?? 0);
}

/** Whether a text is a number that can be read in two ways. */
export function isUnclear(v: Json | undefined): boolean {
  const parts = partsOf(v);
  return parts !== null && digits(parts.number, parts.unit) === null;
}

export interface Moment {
  /** Days since 1970, or null for a time with no date. */
  day: number | null;
  /** Minutes since midnight, or null for a date with no time. */
  minute: number | null;
  /** Minutes ahead of UTC, or null when the text does not say. */
  offset: number | null;
}

const MOMENT =
  /^(?:(\d{4})-(\d\d)-(\d\d))?(?:[T ]?(\d{1,2}):(\d\d)(?::\d\d(?:\.\d+)?)?\s?(Z|[+-]\d\d:?\d\d)?)?$/;

const DAY_MS = 86_400_000;

/** "2027-03-11", "15:30", "2027-03-11T15:30" and the same with "Z" or "+01:00". */
export function momentOf(v: Json | undefined): Moment | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const m = MOMENT.exec(v.trim());
  if (m === null) return null;
  const [, year, month, date, hour, minute, zone] = m;
  let day: number | null = null;
  if (year !== undefined) {
    const at = Date.UTC(Number(year), Number(month) - 1, Number(date));
    if (dayText(at / DAY_MS) !== `${year}-${month}-${date}`) return null;
    day = at / DAY_MS;
  }
  if (hour === undefined) return day === null ? null : { day, minute: null, offset: null };
  if (Number(hour) > 24 || Number(minute) > 59) return null;
  return { day, minute: Number(hour) * 60 + Number(minute), offset: zoneOf(zone) };
}

function zoneOf(zone: string | undefined): number | null {
  if (zone === undefined) return null;
  if (zone === 'Z') return 0;
  const minutes = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2));
  return zone.startsWith('-') ? -minutes : minutes;
}

export const dayText = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** One number to order moments by, in minutes. */
export const instant = (m: Moment): number => (m.day ?? 0) * 1440 + (m.minute ?? 0) - (m.offset ?? 0);

/** Less than this nobody has written down: it is what a computer leaves of a zero. */
const LEAST = 1e-15;
const halfUp = (n: number): number => Math.floor(n + 0.5);

/** 1284.3 is "1,284.30" where it is money, "1,284.3" elsewhere. What is not nothing never reads as 0. */
export function sayNumber(n: number, unit = '', decimals?: number): string {
  const size = Math.abs(n);
  const money = /^([€$£¥]|[A-Z]{3})/.test(unit);
  const whole = Number.isInteger(tidy(size));
  const isSmall = size >= LEAST && halfUp(tidy(size * 10 ** (decimals ?? 2))) === 0;
  // Two digits of it, wherever they begin.
  const places = isSmall ? 1 - Math.floor(Math.log10(size)) : (decimals ?? (whole ? 0 : 2));
  const scale = 10 ** places;
  let text = (halfUp(tidy(size * scale)) / scale).toFixed(places);
  if ((isSmall || (decimals === undefined && !money)) && text.includes('.'))
    text = text.replace(/\.?0+$/, '');
  const [left = '', right] = text.split('.');
  const grouped = left.replace(/\B(?=(\d{3})+$)/g, ',');
  const zero = Number(text) === 0;
  return `${n < 0 && !zero ? '−' : ''}${grouped}${right === undefined ? '' : `.${right}`}`;
}

/** A share or a change in percent: with one decimal, and more only where it would read as nothing. */
export function sayPercent(n: number): string {
  const tenth = halfUp(n * 10) / 10;
  return `${sayNumber(tenth === 0 ? n : tenth)}%`;
}

/** The number with its unit: "26%", "10,412.60 EUR", "€12". */
export function sayAmount(n: number, unit = '', decimals?: number): string {
  const number = sayNumber(n, unit, decimals);
  if (/^[€$£¥]$/.test(unit))
    return number.startsWith('−') ? `−${unit}${number.slice(1)}` : `${unit}${number}`;
  return unit === '' || /^[%°×]/.test(unit) ? `${number}${unit}` : `${number} ${unit}`;
}

/** Minutes as "45 min", "4 h" or "4 h 15". */
export function saySpan(minutes: number): string {
  const all = Math.floor(minutes + 0.5);
  const [h, m] = [Math.floor(all / 60), all % 60];
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

/** The time in "2027-03-11T18:30", or the text itself where there is none. */
export function clockOf(text: string): string {
  const minute = momentOf(text)?.minute ?? null;
  return minute === null ? text : `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;
}

/** The day of a date, of a date with its time, or the first of a month such as "2027-03". Null for anything else. */
export const dayIn = (v: Json | undefined): Moment | null => {
  const m = momentOf(typeof v === 'string' && /^\s*\d{4}-\d\d\s*$/.test(v) ? `${v.trim()}-01` : v);
  return m === null || m.day === null ? null : m;
};
