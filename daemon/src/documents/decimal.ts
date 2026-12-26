/** A decimal number, exact: `c` divided by ten to the power of `e`. */
export interface Decimal {
  c: bigint;
  e: number;
}

const NUMBER = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?$/;
/** No program writes a number beyond this, and one that is would take all memory when it is written out. */
const MAX_POWER = 400;
export const ZERO: Decimal = { c: 0n, e: 0 };

/** The digits that a spreadsheet keeps, and that a number of the machine holds. */
const MOST = 15;

const powers: bigint[] = [1n];
/** Ten to the power of `n`. */
function ten(n: number): bigint {
  for (let i = powers.length; i <= n; i++) powers.push((powers[i - 1] ?? 1n) * 10n);
  return powers[n] ?? 1n;
}

/** Digits with a point or without, so few that a number of the machine holds them exactly: nearly all there are. */
function short(text: string): Decimal | null {
  const from = text.startsWith('-') ? 1 : 0;
  if (text.length === from || text.length > MOST) return null;
  let [c, point] = [0, -1];
  for (let i = from; i < text.length; i++) {
    const digit = text.charCodeAt(i) - 48;
    if (digit >= 0 && digit <= 9) c = c * 10 + digit;
    else if (digit === -2 && point < 0 && i > from && i < text.length - 1) point = i;
    else return null;
  }
  return { c: BigInt(from === 1 ? -c : c), e: point < 0 ? 0 : text.length - point - 1 };
}

/** Null for a text that is no number. */
export function parse(text: string): Decimal | null {
  const known = short(text);
  if (known !== null) return known;
  const m = NUMBER.exec(text);
  if (m === null) return null;
  const [, sign = '', whole = '', part = '', power = '0'] = m;
  if (whole === '' && part === '') return null;
  const p = Number(power);
  if (Math.abs(p) > MAX_POWER || whole.length + part.length > MAX_POWER) return null;
  const digits = BigInt(whole + part);
  const c = sign === '-' ? -digits : digits;
  const e = part.length - p;
  return e < 0 ? { c: c * ten(-e), e: 0 } : { c, e };
}

export const add = (a: Decimal, b: Decimal): Decimal =>
  a.e === b.e
    ? { c: a.c + b.c, e: a.e }
    : a.e > b.e
      ? { c: a.c + b.c * ten(a.e - b.e), e: a.e }
      : { c: a.c * ten(b.e - a.e) + b.c, e: b.e };

export const multiply = (a: Decimal, b: Decimal): Decimal => ({ c: a.c * b.c, e: a.e + b.e });
export const negate = (a: Decimal): Decimal => ({ c: -a.c, e: a.e });
export const magnitude = (a: Decimal): Decimal => (a.c < 0n ? negate(a) : a);

export function compare(a: Decimal, b: Decimal): number {
  const [x, y] = a.e >= b.e ? [a.c, b.c * ten(a.e - b.e)] : [a.c * ten(b.e - a.e), b.c];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Rounded half away from zero. */
function divided(a: bigint, b: bigint): bigint {
  const [n, d] = [a < 0n ? -a : a, b < 0n ? -b : b];
  const q = (2n * n + d) / (2n * d);
  return a < 0n === b < 0n ? q : -q;
}
const lengthOf = (c: bigint): number => (c < 0n ? -c : c).toString().length;

/** To so many digits that count, half away from zero. */
export function toDigits(a: Decimal, digits: number): Decimal {
  const over = lengthOf(a.c) - digits;
  if (over <= 0) return a;
  const c = divided(a.c, ten(over));
  return a.e >= over ? { c, e: a.e - over } : { c: c * ten(over - a.e), e: 0 };
}

/** To so many places behind the point at most, half away from zero. */
export const toPlaces = (a: Decimal, places: number): Decimal =>
  a.e <= places ? a : { c: divided(a.c, ten(a.e - places)), e: places };

/** Exact where it ends, else with 20 digits that count. */
export function average(sum: Decimal, count: number): Decimal {
  const more = 20 + String(count).length;
  return trimmed(toDigits({ c: divided(sum.c * ten(more), BigInt(count)), e: sum.e + more }, 20));
}

/** Without zeros at the end of the fraction that say nothing, and with those of a whole number. */
function trimmed(a: Decimal): Decimal {
  let [c, e] = a.e < 0 ? [a.c * ten(-a.e), 0] : [a.c, a.e];
  while (e > 0 && c % 10n === 0n) [c, e] = [c / 10n, e - 1];
  return { c, e };
}

/** Plain digits with a point, without a power of ten and without zeros at the end of the fraction. */
export function format(a: Decimal): string {
  const { c, e } = trimmed(a);
  if (e === 0) return c.toString();
  const digits = (c < 0n ? -c : c).toString().padStart(e + 1, '0');
  return `${c < 0n ? '-' : ''}${digits.slice(0, -e)}.${digits.slice(-e)}`;
}
/** Moves the point: 12.5 percent is 0.125. */
export const scaled = (a: Decimal, places: number): Decimal => ({ c: a.c, e: a.e + places });

/** What a program that counts in binary may be off by when it has added these: `size` is the sum without signs. */
export const slackOf = (size: Decimal, count: number): number =>
  4 * Math.sqrt(Math.max(1, count)) * 2 ** -52 * Number(format(size));

export function isClose(a: Decimal, b: Decimal, slack: number): boolean {
  const off = magnitude(add(a, negate(b)));
  return off.c === 0n || Number(format(off)) <= slack;
}

/**
 * The digits of a number cell. A spreadsheet keeps 15 that count; what a file holds beyond that in a fraction is the
 * noise of its binary form, so 1.1000000000000001 is 1.1. Null for a whole number with more: that is a mark such as a
 * card number, and its last digits are lost already or matter.
 */
export function cellDigits(raw: string): string | null | undefined {
  if (raw.length <= MOST && /^-?\d+(?:\.\d+)?$/.test(raw)) return raw;
  const text = raw.trim();
  const a = parse(text);
  if (a === null) return undefined;
  if (/^[+-]?\d+$/.test(text)) return text.replace(/^[+-]?0*(?=\d)/, '').length > MOST ? null : format(a);
  return format(toDigits(a, MOST));
}
