import { amountsIn } from '../teach/checks.ts';

/** A figure as a page or a service said it, in one unit of its kind, so that two of them can be held against each other. */
export interface Measure {
  value: number;
  /** A currency, `min`, `m`, or nothing for a plain number. */
  unit: string;
}
/** A price by the piece says nothing of the whole. */
const BY_THE_PIECE =
  /(?<!\p{L})(?:per|pro|je|par|por)\s+\p{L}+|(?<!\p{L})(?:a|an) (?:night|day|week|month|person|passenger|guest|room|way|leg)(?!\p{L})|\/\s?(?:night|day|week|month|person|pers|pp|nt|nacht|tag|nuit|noche)(?!\p{L})|(?<!\p{L})(?:each|nightly|daily|weekly|monthly|pp|p\.p\.)(?!\p{L})/iu;
/** "From 200 EUR", "200 to 300", "about 5", "200 plus taxes": no figure that anything can be held against. */
const NOT_EXACT =
  /(?<!\p{L})(?:from|about|around|approx|circa|ca|up to|at least|more than|over|under|ab|etwa|bis|desde|dès|before|plus|excl\p{L}*|without|zzgl)(?!\p{L})|~|\d\s*\+|\d\s*(?:-|–|to|bis)\s*\d/iu;
/** Dollars of another country than the one that "$" alone stands for. */
const OTHER_DOLLARS = /(?<!\p{L})(?!US\$)\p{L}{1,3}\$/iu;
const NONE = /^(?:non-?stop|direct|none|no (?:stops?|changes?)|direkt|ohne)$/iu;

const DAYS = String.raw`(?<d>\d+)\s*(?:d|days?|tage?)(?!\p{L})`;
const HOURS = String.raw`(?<h>\d+(?:[.,]\d+)?)\s*(?:h|hrs?|hours?|std|stunden?)(?!\p{L})`;
const MINUTES = String.raw`(?<m>\d+)\s*(?:m|mins?|minutes?|minuten?)(?!\p{L})`;
const TIME = new RegExp(`^(?:${DAYS})?[\\s,]*(?:${HOURS})?[\\s,]*(?:(?:and|und) )?(?:${MINUTES})?$`, 'iu');
const SHORT = /^(\d{1,3})(?:h|:)(\d{2})(?: ?h)?$/iu;
const LENGTH =
  /^(\d+(?:[.,]\d+)?)\s*(km|kilomet(?:er|re)s?|m|met(?:er|re)s?|mi|miles?|ft|feet)(?!\p{L})(?: away)?$/iu;
const METRES: readonly [RegExp, number][] = [
  [/^k/i, 1000],
  [/^mi/i, 1609.344],
  [/^f/i, 0.3048],
  [/^m/i, 1],
];
/** "4.5", "4.5 stars", "4.5/5": out of five, as stars are. "9.1/10" is another scale. */
const STARS = /^(\d(?:[.,]\d+)?)\s*(?:stars?|sterne?n?|★|\*|\/\s?5|out of 5|von 5)$/iu;
const numberOf = (s: string | undefined): number => (s === undefined ? 0 : Number(s.replace(',', '.')));

/** The one figure that a text holds. Null: there is none, more than one, or one that is not of the whole or not exact. */
export function measureOf(text: string, field = ''): Measure | null {
  const said = text.replace(/\s+/gu, ' ').trim();
  if (said === '') return null;
  if (NONE.test(said)) return { value: 0, unit: '' };
  if ([BY_THE_PIECE, NOT_EXACT, OTHER_DOLLARS].some((form) => form.test(said))) return null;
  const isTime = field === 'duration';
  const short = isTime ? SHORT.exec(said) : null;
  if (short !== null) return { value: numberOf(short[1]) * 60 + numberOf(short[2]), unit: 'min' };
  const time = TIME.exec(said)?.groups;
  if (time !== undefined && (isTime || !/^\d+ ?m$/iu.test(said)))
    return {
      value: numberOf(time['d']) * 1440 + numberOf(time['h']) * 60 + numberOf(time['m']),
      unit: 'min',
    };
  const length = LENGTH.exec(said);
  if (length !== null) {
    const metres = METRES.find(([form]) => form.test(length[2] ?? ''))?.[1] ?? 1;
    return { value: numberOf(length[1]) * metres, unit: 'm' };
  }
  const stars = STARS.exec(said);
  if (stars !== null) return { value: numberOf(stars[1]), unit: '' };
  if (/\d\s*(?:[/%:]|out of|von)/iu.test(said)) return null;
  const all = amountsIn(said);
  const [one] = all;
  if (one === undefined || all.length > 1 || (said.match(/\d[\d.,]*/gu) ?? []).length > 1) return null;
  return { value: Number(one.value), unit: one.currency ?? currencyIn(said) };
}
/** "900 SEK", "CHF 900": a code that stands beside the figure. */
const currencyIn = (said: string): string =>
  /(?<![\p{L}\d])([A-Z]{3}) ?\d|\d ?([A-Z]{3})(?![\p{L}\d])/u
    .exec(said)
    ?.slice(1)
    .find((c) => c !== undefined) ?? '';
/** Below zero when `x` is the smaller. Null: they are of two kinds. */
export const between = (x: Measure, y: Measure): number | null =>
  x.unit === y.unit ? x.value - y.value : null;
/** "At most 900" names no currency, so it holds for whichever a row has. A length of time is no plain number. */
export const inUnitOf = (limit: Measure, is: Measure): Measure =>
  limit.unit === '' && /^[A-Z]{3}$/.test(is.unit) ? { ...limit, unit: is.unit } : limit;
