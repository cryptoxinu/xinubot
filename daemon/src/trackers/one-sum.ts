import type { JsonObject } from '@xinu/proto';
import type { DayRates, RatesFound } from '../lookups/rates.ts';
import { SERVICES } from '../lookups/services.ts';
import { amountText, digitsOf } from './values.ts';

/** Thrown out of a sum: there are amounts in another currency, and nobody has given the rates yet. */
export class NeedsRates extends Error {}

/** `found`: the rates of the day, or why there are none. */
export interface OneSumAsked {
  to: string;
  found?: RatesFound;
}
/** What all rows of one field come to, by currency. */
export interface PerCurrency {
  field: string;
  all: ReadonlyMap<string, bigint>;
}

/**
 * The one sum that the owner has asked for, in the currency that they named. Each currency is converted as a whole and
 * rounded once, so that the parts on the page add up to the sum. What has no rate is in no sum, and is named.
 */
export function oneSumOf(sums: readonly PerCurrency[], { to, found }: OneSumAsked): JsonObject {
  const isMixed = sums.some((s) => [...s.all.keys()].some((currency) => currency !== to));
  if (!isMixed)
    return { oneSum: sums.map(({ field, all }) => ({ field, sum: amountText(all.get(to) ?? 0n, to) })) };
  if (found === undefined) throw new NeedsRates('the rates of the day are needed');
  if ('why' in found) return without(found.why);
  const { rates } = found;
  const { asks, credit, creditUrl } = SERVICES.rates;
  if (!isIn(rates, to)) return without(`${asks} gives no rate for ${to}.`);
  return {
    oneSum: sums.map((s) => ({ field: s.field, ...added(s, to, rates) })),
    rates: { day: rates.day, source: credit, url: creditUrl },
    oneSumNote: `Say with the one sum that it is at the rates of ${credit} of ${rates.day}. An amount in notInIt is not part of it: say so`,
  };
}
const without = (why: string): JsonObject => ({
  noOneSum: why,
  oneSumNote:
    'Give the sums per currency, and say in one line why there is no single one. Convert nothing yourself',
});
const isIn = ({ perEuro }: DayRates, currency: string): boolean => Object.hasOwn(perEuro, currency);

function added({ all }: PerCurrency, to: string, rates: DayRates): JsonObject {
  const known = [...all].filter(([currency]) => isIn(rates, currency));
  const missing = [...all].filter(([currency]) => !isIn(rates, currency));
  const parts = known.map(([from, minor]) => ({ from, minor, is: converted(minor, from, to, rates) }));
  return {
    sum: amountText(
      parts.reduce((n, p) => n + p.is, 0n),
      to,
    ),
    parts: parts.map(({ from, minor, is }) => ({
      of: amountText(minor, from),
      ...(from === to
        ? {}
        : { is: amountText(is, to), rate: `1 ${from} = ${shownRate(from, to, rates)} ${to}` }),
    })),
    ...(missing.length === 0 ? {} : { notInIt: missing.map(([from, minor]) => amountText(minor, from)) }),
  };
}

/** Whole numbers all the way, and half of the smallest coin goes away from zero. */
function converted(minor: bigint, from: string, to: string, rates: DayRates): bigint {
  if (from === to) return minor;
  const [a, b] = [fraction(rates.perEuro[from] ?? '0'), fraction(rates.perEuro[to] ?? '0')];
  const n = minor * 10n ** BigInt(digitsOf(to)) * b.n * a.d;
  const d = 10n ** BigInt(digitsOf(from)) * b.d * a.n;
  const size = (2n * (n < 0n ? -n : n) + d) / (2n * d);
  return n < 0n ? -size : size;
}
function fraction(digits: string): { n: bigint; d: bigint } {
  const [whole = '0', part = ''] = digits.split('.');
  return { n: BigInt(whole + part), d: 10n ** BigInt(part.length) };
}
const RATE = new Intl.NumberFormat('en', { maximumSignificantDigits: 6, useGrouping: false });
const shownRate = (from: string, to: string, { perEuro }: DayRates): string =>
  RATE.format(Number(perEuro[to]) / Number(perEuro[from]));
