import type { Json } from '@xinu/proto';

/**
 * How a view reads a number and a time out of a cell, and how it says them again. `Rules/Numbers.swift` in XinuKit does
 * the same, and `proto/vectors/views-derive-v1.json` holds both to it.
 */
export interface Amount {
  n: number;
  unit: string;
}

const NUMBER = String.raw`\d{1,3}(?:[,\u00a0\u202f ]\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+,\d+|\d+(?:[.,]\d+)?`;
const AMOUNT = new RegExp(String.raw`^([€$£¥]?)\s?([+\-−–]?)\s?(${NUMBER})\s?([^\d\s,.;:]\D{0,19})?$`, 'u');

/** Two signs of one currency. */
const SAME_UNIT: Record<string, string> = { '€': 'EUR', '£': 'GBP' };
export const canonical = (unit: string): string => SAME_UNIT[unit] ?? unit;

/** 12 digits, so that 0.1 + 0.2 is 0.3 in both languages. */
export const tidy = (n: number): number => Number(n.toPrecision(12));

export function digits(text: string): number {
  const plain = text.replace(/[\u00a0\u202f ]/g, '');
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(plain)) return Number(plain.replaceAll('.', '').replace(',', '.'));
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(plain)) return Number(plain.replaceAll(',', ''));
  return Number(plain.replace(',', '.'));
}

/** A number, or a text that is one number with its unit: "1,284.30 EUR", "−6.2%", "€12". */
export function amountOf(v: Json | undefined): Amount | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { n: v, unit: '' } : null;
  if (typeof v !== 'string') return null;
  const [, sign = '', minus = '', number = '', unit = ''] = AMOUNT.exec(v.trim()) ?? [];
  if (number === '') return null;
  const n = digits(number);
  return { n: minus === '' || minus === '+' ? n : -n, unit: sign === '' ? unit.trim() : sign };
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

/** 1284.3 is "1,284.30" where it is money, "1,284.3" elsewhere. */
export function sayNumber(n: number, unit = '', decimals?: number): string {
  const size = Math.abs(n);
  const money = /^([€$£¥]|[A-Z]{3})/.test(unit);
  const whole = Number.isInteger(tidy(size));
  const places = decimals ?? (whole ? 0 : 2);
  const scale = 10 ** places;
  let text = (Math.floor(tidy(size * scale) + 0.5) / scale).toFixed(places);
  if (decimals === undefined && !money && text.includes('.')) text = text.replace(/\.?0+$/, '');
  const [left = '', right] = text.split('.');
  const grouped = left.replace(/\B(?=(\d{3})+$)/g, ',');
  const zero = Number(text) === 0;
  return `${n < 0 && !zero ? '−' : ''}${grouped}${right === undefined ? '' : `.${right}`}`;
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
