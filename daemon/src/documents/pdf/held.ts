import {
  type Decimal,
  ZERO,
  add,
  compare,
  format,
  magnitude,
  negate,
  parse,
  scaled,
  toPlaces,
} from '../decimal.ts';
import { currencyOf } from '../formats.ts';
import { numberText } from '../numbers.ts';
import { type Look, lookOf } from './scripts.ts';

/**
 * How a field of a form keeps a number (rule 26). A field with the look of a number, and one that the form works out, holds
 * bare digits with a point, whatever it shows: that is what programs for forms write there and what they count with. All
 * else in it was put there by somebody, and is read as people read it.
 */
export function shownAs(value: Decimal, look: Look | undefined): string {
  if (look === undefined) return format(value);
  const { places, signs, isPercent, brackets, before, after } = look;
  const rounded = toPlaces(isPercent ? scaled(value, -2) : value, places);
  const [whole = '', part = ''] = format(magnitude(rounded)).split('.');
  const digits = `${whole.replaceAll(/\B(?=(?:\d{3})+$)/g, signs[0])}${places === 0 ? '' : `${signs[1]}${part.padEnd(places, '0')}`}`;
  const text = `${before}${digits}${after}${isPercent ? '%' : ''}`;
  if (compare(rounded, ZERO) >= 0) return text;
  return brackets ? `(${text})` : `-${text}`;
}

const HELD = /^-?\d+(?:\.\d+)?$/;
/** The number that a program for forms has left in a field, or null for another text. */
export const heldIn = (text: string): Decimal | null => (HELD.test(text.trim()) ? parse(text.trim()) : null);

/** What a field shows for the bare number that it holds, where that is another text. */
export function seenFor(held: string, look: Look | null | undefined): string | null {
  const value = heldIn(held);
  const seen = look == null || value === null ? held : shownAs(value, look);
  return seen === held ? null : seen;
}
/** The same, from the script that shows the field. */
export const seenBy = (held: string, script: string | undefined): string | null =>
  seenFor(held, lookOf(script));

/** `5.-` is five francs and `1e3` may be a mark, so nobody can say for sure what they count. */
const UNSURE = /[.,]\s*[-\u2212\u2013]\)?$|\d[eE][+-]?\d/;
const ONE: Decimal = { c: 1n, e: 0 };
const isShare = (value: Decimal): boolean => compare(magnitude(value), ONE) < 0;
/** Without the currency or the unit that the field shows by itself. */
const without = (text: string, look: Look | null | undefined): string =>
  [look?.before, look?.after].reduce<string>((t, s) => t.replace(s?.trim() ?? '', ''), text).trim();

/** `4,500`: with a comma before just three digits it is thousands, as the owner writes it. */
const THOUSANDS = /^\D*\d{1,3},\d{3}\D*$/;
/**
 * What a text that somebody has typed counts as: nothing in it is none. Null: nobody can say it. `isGiven`: it comes from the
 * owner now. What stood in the file is read by the signs that its field shows.
 */
export function typedIn(text: string, look: Look | null | undefined, isGiven = false): Decimal | null {
  const t = without(text, look);
  if (t === '') return text.trim() === '' ? ZERO : null;
  const n = UNSURE.test(t) ? null : numberText(t);
  if (n === null || (n.percent === true && look?.isPercent !== true)) return null;
  const { point, comma } = n;
  const digits =
    point === null || comma === null || point === comma
      ? (point ?? comma)
      : (isGiven || look == null) && THOUSANDS.test(t)
        ? point
        : look == null
          ? null
          : look.signs[1] === '.'
            ? point
            : comma;
  const value = digits === null ? null : parse(digits);
  // 19 in a field for a share is 1900 % to a program for forms, and 19 % to whoever has typed it.
  return value !== null && look?.isPercent === true && n.percent !== true && !isShare(value) ? null : value;
}

/** What a bot gives to a field with the look of a number. `why`: it can mean two things. Null: it is no number. */
export function givenTo(text: string, look: Look): { value: Decimal } | { why: string } | null {
  const t = without(text, look);
  const n = t === '' || UNSURE.test(t) ? null : numberText(t);
  if (n === null) return null;
  const own = currencyOf(look.before) ?? currencyOf(look.after);
  if (n.unit !== undefined && n.unit !== own)
    return {
      why:
        own === null
          ? `shows a number without a currency. Give it without ${n.unit}, if that is what the form counts in`
          : `counts in ${own}, and this is in ${n.unit}`,
    };
  const { point, comma } = n;
  if (look.signs[1] === ',' && HELD.test(t) && point !== null && comma !== null && point !== comma)
    return {
      why: `shows a comma before the fraction, so "${t}" can be ${comma} or ${point.replace('.', ',')}0. Give it as one of these`,
    };
  const value = typedIn(text, look, true);
  if (value === null && look.isPercent && n.percent !== true)
    return { why: 'shows a share. Give it with its sign, as 19%, or as a part of one, as 0.19' };
  return value === null ? null : { value };
}

/** Whether a picture of the field shows another number than this one, or a number that nobody can read. */
export function showsOther(
  pictures: readonly string[],
  value: Decimal,
  look: Look | null | undefined,
): boolean {
  // How a script of the form shows it, nobody knows here.
  if (look === null) return false;
  const places = look === undefined ? null : look.places + (look.isPercent ? 2 : 0);
  return pictures.some((picture) => {
    const text = picture.replaceAll(/\s/g, '');
    if (!/\d/.test(text)) return false;
    const seen = typedIn(text, look);
    if (seen === null) return heldIn(text) === null || compare(heldIn(text) ?? ZERO, value) !== 0;
    const [a, b] = look?.isRed === true ? [magnitude(seen), magnitude(value)] : [seen, value];
    // Programs round a half in ways of their own, and more than a half is left open by none.
    const far = magnitude(add(a, negate(b)));
    return compare(far, places === null ? ZERO : { c: 5n, e: places + 1 }) > 0;
  });
}
/** A share of more than all is rare, and mostly a number that somebody typed without its sign. */
export const isDoubtful = (value: Decimal, look: Look | null | undefined): boolean =>
  look?.isPercent === true && compare(magnitude(value), ONE) > 0;

/**
 * What a program for forms counts a text as: the first comma is a point, and what follows the number is passed over
 * (`AFMakeNumber`). It takes `1.234,50` for 1.234.
 */
export function countedAs(text: string): number {
  const n = Number.parseFloat(text.trim().replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}
