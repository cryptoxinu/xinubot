import { amountsIn } from '../teach/checks.ts';
import { measureOf } from '../ends/measure.ts';

/** A sum of money: a decimal text, never a number that rounds, with the three letters of its currency. */
export interface Money {
  amount: string;
  currency: string;
}
/** What so many points are worth, one of them where no number stands. */
export type Worth = Money & { per?: number };

/**
 * The one sum of the whole that a text of a page says. Null: there is none, more than one, one by the day or the person, a
 * "from", or one whose currency nobody can tell. Such a text is shown as the page has it and is not ranked.
 */
export function moneyIn(text: string): Money | null {
  const m = measureOf(text);
  if (m === null || !/^[A-Z]{3}$/.test(m.unit)) return null;
  const [one] = amountsIn(text.replace(/\s+/gu, ' ').trim());
  return one === undefined ? null : { amount: one.value, currency: m.unit };
}
const POINTS =
  /(?<![\p{L}\p{N}.,])(\d{1,3}(?:[.,\s'’]\d{3})+|\d+)\s*(points?|pts|miles|punkte|meilen|puntos|millas|avios)(?!\p{L})/giu;
/** "42,000 points". Null: none, or more than one. */
export function pointsIn(text: string): number | null {
  const all = [...text.matchAll(POINTS)].map((m) => Number((m[1] ?? '').replace(/\D/g, '')));
  const [one] = all;
  return one === undefined || all.length > 1 ? null : one;
}
/** What the points of one programme are called, in one spelling. A place can have two of them, such as points and miles. */
export type PointsUnit = 'points' | 'miles' | 'avios';
export function unitIn(text: string): PointsUnit {
  const word = [...text.matchAll(POINTS)][0]?.[2]?.toLowerCase() ?? '';
  return word === 'avios' ? 'avios' : ['miles', 'meilen', 'millas'].includes(word) ? 'miles' : 'points';
}

/** What a text says beside its points: "+ 96 EUR" of "42,000 points + 96 EUR". Null: nothing that could be money. */
export function besidePoints(text: string): string | null {
  const rest = text.replace(POINTS, ' ');
  return /[\d+]/.test(rest) ? rest.replace(/^[\s+&,;·-]*(?:(?:and|plus)\s+)?/iu, '').trim() : null;
}

/** Four places are enough for each currency there is, and for a worked figure. */
const PLACES = 4;
const UNIT = 10_000n;
export function minor(amount: string): bigint {
  const [whole = '0', part = ''] = amount.replace(/^-/, '').split('.');
  const n = BigInt(whole) * UNIT + BigInt(part.slice(0, PLACES).padEnd(PLACES, '0') || '0');
  return amount.startsWith('-') ? -n : n;
}
export function decimal(n: bigint): string {
  const abs = n < 0n ? -n : n;
  const part = String(abs % UNIT)
    .padStart(PLACES, '0')
    .replace(/0+$/, '');
  const cents = part === '' ? '' : `.${part.padEnd(2, '0')}`;
  return `${n < 0n ? '-' : ''}${abs / UNIT}${cents}`;
}
/** Null: they are of two currencies. */
export const less = (x: Money, y: Money): Money | null =>
  x.currency === y.currency
    ? { amount: decimal(minor(x.amount) - minor(y.amount)), currency: x.currency }
    : null;
export const plus = (x: Money, y: Money): Money | null =>
  x.currency === y.currency
    ? { amount: decimal(minor(x.amount) + minor(y.amount)), currency: x.currency }
    : null;
/** The amount as code works it out with a rate: rounded to cents, and only ever shown with "about". */
export const times = (amount: string, rate: number): string =>
  decimal(BigInt(Math.round((Number(minor(amount)) / Number(UNIT)) * rate * 100)) * (UNIT / 100n));

/** What points come to, rounded to cents. */
export function worthOfPoints(points: number, { amount, currency, per = 1 }: Worth): Money {
  const [n, cent] = [minor(amount) * BigInt(points), (UNIT / 100n) * BigInt(per)];
  return { amount: decimal(((2n * n + cent) / (2n * cent)) * (UNIT / 100n)), currency };
}

const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const shownMoney = ({ amount, currency }: Money): string => {
  const [whole = '0', part = ''] = decimal(minor(amount)).split('.');
  return `${grouped(whole)}${part === '' ? '' : `.${part}`} ${currency}`;
};
export const shownPoints = (n: number, unit: PointsUnit): string => `${grouped(String(n))} ${unit}`;
