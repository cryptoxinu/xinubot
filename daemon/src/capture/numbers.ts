import { type Decimal, add, compare, parse, scaled } from '../documents/decimal.ts';
import { currencyOf } from '../documents/formats.ts';
import { numberText } from '../documents/numbers.ts';
import { MANY, SMALL } from './tables.ts';
import { type Token, tokensOf } from './tokens.ts';

/** One way to read the words from a place on: up to where, and as what. */
export interface Read<T> {
  to: number;
  value: T;
}
const HALF: Decimal = { c: 5n, e: 1 };

const alone = (reads: Read<Decimal>[]): Read<Decimal>[] =>
  reads.filter((x, i) => reads.findIndex((y) => y.to === x.to && compare(y.value, x.value) === 0) === i);
const isWord = (all: readonly Token[], i: number, ...words: string[]): boolean =>
  words.includes(all[i]?.word ?? '');
/** The number under a hundred that begins here, of one word or two: `twenty five`. */
function under100(all: readonly Token[], i: number): Read<number> | null {
  const first = SMALL.get(all[i]?.word ?? '');
  if (first === undefined) return null;
  const next = SMALL.get(all[i + 1]?.word ?? '');
  const isTens = first >= 20 && first % 10 === 0;
  return isTens && next !== undefined && next < 10
    ? { to: i + 2, value: first + next }
    : { to: i + 1, value: first };
}
const manyAt = (all: readonly Token[], i: number): number | undefined => MANY[all[i]?.word ?? ''];

/** `two hundred and forty`, `a thousand two hundred`: the largest part first. */
function spelled(all: readonly Token[], i: number): Read<Decimal> | null {
  let [at, sum, group, last] = [i, 0n, null as bigint | null, Infinity];
  for (;;) {
    const joins = at > i && isWord(all, at, 'and', 'und') ? 1 : 0;
    const small = under100(all, at + joins);
    const zeros = manyAt(all, at);
    if (small !== null && group === null) {
      group = BigInt(small.value);
      at = small.to;
    } else if (zeros === 2 && (group ?? 1n) < 100n && last > 2) {
      const hundreds = (group ?? 1n) * 100n;
      const begins = at + 1;
      const more = isWord(all, begins, 'and', 'und') ? 1 : 0;
      const rest = under100(all, begins + more);
      group = hundreds + BigInt(rest?.value ?? 0);
      at = rest?.to ?? begins;
    } else if (zeros !== undefined && zeros > 2 && zeros < last) {
      sum += (group ?? 1n) * 10n ** BigInt(zeros);
      [group, last] = [null, zeros];
      at++;
    } else break;
  }
  return at === i ? null : { to: at, value: { c: sum + (group ?? 0n), e: 0 } };
}

/** The digits that somebody says one by one behind "point". */
function behindPoint(all: readonly Token[], i: number): Read<Decimal> | null {
  if (!isWord(all, i, 'point', 'komma')) return null;
  let [at, digits] = [i + 1, ''];
  for (;;) {
    const t = all[at];
    const n = t?.kind === 'number' && /^\d+$/.test(t.word) ? t.word : SMALL.get(t?.word ?? '');
    if (n === undefined || (digits !== '' && String(n).length > 1)) break;
    digits += String(n);
    at++;
  }
  return digits === '' ? null : { to: at, value: { c: BigInt(digits), e: digits.length } };
}

/**
 * Each way in which a number can stand here. "1,200" can be two of them, and whoever asks has to know which. Unlike the
 * check of money (`SaidWords`) nothing is read generously: a letter behind the digits is left to who knows the unit.
 */
export function numbersAt(all: readonly Token[], i: number): Read<Decimal>[] {
  const t = all[i];
  if (t === undefined) return [];
  if (t.kind === 'number') {
    const n = numberText(t.word);
    const plain = [n?.point, n?.comma].flatMap((d) => {
      const value = d == null || n?.zeros === true ? null : parse(d);
      return value === null ? [] : [{ to: i + 1, value }];
    });
    return alone(plain.flatMap((x) => [x, ...withMore(all, x)]));
  }
  if (isWord(all, i, 'half', 'halb', 'halbe', 'halben', 'halbes')) {
    const to = isWord(all, i + 1, 'a', 'an') ? i + 2 : i + 1;
    return [{ to, value: HALF }];
  }
  const said = spelled(all, i);
  if (said === null) return [];
  const point = behindPoint(all, said.to);
  return alone([
    said,
    ...(point === null ? [] : [{ to: point.to, value: add(said.value, point.value) }]),
    ...withMore(all, said),
  ]);
}
/** "5 thousand", "2 and a half". */
function withMore(all: readonly Token[], x: Read<Decimal>): Read<Decimal>[] {
  const zeros = all[x.to - 1]?.kind === 'number' ? manyAt(all, x.to) : undefined;
  const times = zeros === undefined ? [] : [{ to: x.to + 1, value: scaled(x.value, -zeros) }];
  const isHalf = isWord(all, x.to, 'and', 'und') && isWord(all, x.to + 1, 'a', 'an', 'ein', 'one');
  const half =
    isHalf && isWord(all, x.to + 2, 'half', 'halb') ? [{ to: x.to + 3, value: add(x.value, HALF) }] : [];
  return [...times, ...half];
}

/** Every number that a text says, in each way that it can be read. */
export function figuresIn(text: string): Decimal[] {
  const all = tokensOf(text);
  return all.flatMap((_, i) => numbersAt(all, i).map((x) => x.value));
}

/** What people call the money of a country. A dollar is that of many. */
const NAMED: readonly [names: string, codes: readonly string[]][] = [
  ['€ euro euros', ['EUR']],
  ['£ pound pounds quid pfund', ['GBP']],
  ['$ dollar dollars buck bucks', ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD']],
  ['¥', ['JPY', 'CNY']],
  ['yen', ['JPY']],
  ['franken', ['CHF']],
  ['zł zloty zlotys złoty złotych', ['PLN']],
];
const CURRENCY = new Map(NAMED.flatMap(([names, codes]) => names.split(' ').map((n) => [n, codes] as const)));
/** Three letters that are no word of ours. "All" and "try" are currencies too, and nobody means them. */
const CODES = new Set(
  'eur usd gbp chf jpy cad aud nzd sek nok dkk pln czk huf cny inr brl mxn zar'.split(' '),
);

/** The currencies that this word can name. */
export function currenciesOf(word: string): readonly string[] {
  const named = CURRENCY.get(word);
  if (named !== undefined) return named;
  const code = CODES.has(word) ? currencyOf(word) : null;
  return code === null ? [] : [code];
}
