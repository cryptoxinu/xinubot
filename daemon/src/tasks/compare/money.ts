import { amountsIn } from '../teach/checks.ts';
import { measureOf } from '../ends/measure.ts';

/** A sum of money: a decimal text, never a number that rounds, with the three letters of its currency. */
export interface Money {
  amount: string;
  currency: string;
}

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
  /(?<![\p{L}\p{N}.,])(\d{1,3}(?:[.,\s'’]\d{3})+|\d+)\s*(?:points?|pts|miles|punkte|meilen|puntos|millas|avios)(?!\p{L})/giu;
/** "42,000 points". Null: none, or more than one. */
export function pointsIn(text: string): number | null {
  const all = [...text.matchAll(POINTS)].map((m) => Number((m[1] ?? '').replace(/\D/g, '')));
  const [one] = all;
  return one === undefined || all.length > 1 ? null : one;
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

const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const shownMoney = ({ amount, currency }: Money): string => {
  const [whole = '0', part = ''] = decimal(minor(amount)).split('.');
  return `${grouped(whole)}${part === '' ? '' : `.${part}`} ${currency}`;
};
export const shownPoints = (n: number): string => `${grouped(String(n))} points`;
