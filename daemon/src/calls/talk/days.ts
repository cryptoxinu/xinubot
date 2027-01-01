/* Days as people say them, read without a model. */

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october'],
  ...['november', 'december'],
];
const ONES = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const NTH: readonly string[] = [
  ...[...ONES, 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth'],
  ...['seventeenth', 'eighteenth', 'nineteenth', 'twentieth', ...ONES.map((x) => `twenty-${x}`)],
  ...['thirtieth', 'thirty-first'],
];
const MONTH = `(${MONTHS.join('|')})`;
// The longer word first: "twenty-first" is no "first".
const WORD = [...NTH]
  .sort((a, b) => b.length - a.length)
  .join('|')
  .replaceAll('-', '[- ]');
const ORDINAL = `(${WORD}|\\d{1,2}(?:st|nd|rd|th))`;
const END = '(?![\\d:/])';

/** One day as it was named. What nobody has said of it is null. */
export interface DaySaid {
  /** 1 is Monday. */
  weekday: number | null;
  month: number | null;
  day: number | null;
  /** So many days from the one on which it is said. */
  ahead: number | null;
  /** "Next Tuesday", which is this one for some and the one after it for others. */
  isNext: boolean;
  /** "This Tuesday", which is the nearest one for everybody. */
  isThis: boolean;
  /** Where it stands. */
  index: number;
  end: number;
}
type Found = Partial<Pick<DaySaid, 'weekday' | 'month' | 'day' | 'ahead' | 'isNext' | 'isThis'>>;

const dayOf = (word: string): number => {
  const n = Number.parseInt(word, 10);
  return Number.isNaN(n) ? NTH.indexOf(word.toLowerCase().replace(' ', '-')) + 1 : n;
};
const monthOf = (word: string): number => MONTHS.indexOf(word.toLowerCase()) + 1;
const WAYS: readonly (readonly [RegExp, (m: readonly string[]) => Found])[] = [
  [
    new RegExp(`\\b${MONTH} (?:the )?(${WORD}|\\d{1,2}(?:st|nd|rd|th)?)\\b${END}`, 'giu'),
    ([, month = '', day = '']) => ({ month: monthOf(month), day: dayOf(day) }),
  ],
  [
    new RegExp(`\\b(?:the )?${ORDINAL} (?:of )?${MONTH}\\b`, 'giu'),
    ([, day = '', month = '']) => ({ month: monthOf(month), day: dayOf(day) }),
  ],
  [/(?<![\d/:])(\d{1,2})\/(\d{1,2})(?![\d/:])/gu, ([, m, d]) => ({ month: Number(m), day: Number(d) })],
  [
    // "The first one" is no day.
    new RegExp(`\\bthe ${ORDINAL}\\b${END}(?! (?:one|time|slot|option|appointment|visit)\\b)`, 'giu'),
    ([, day = '']) => ({ day: dayOf(day) }),
  ],
  [
    new RegExp(`\\b(next |this (?:coming )?)?(${WEEKDAYS.join('|')})\\b( (?:of )?next week\\b)?`, 'giu'),
    ([, before = '', name = '', after]) => ({
      weekday: WEEKDAYS.indexOf(name.toLowerCase()) + 1,
      isNext: /^next/iu.test(before) || Boolean(after),
      isThis: /^this/iu.test(before) && !after,
    }),
  ],
  [/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/giu, () => ({ ahead: 0 })],
  [/\btomorrow\b/giu, () => ({ ahead: 1 })],
];

/** Every day that is named, in its order. "Tuesday, January 5th" is one. */
export function datesIn(text: string): DaySaid[] {
  const all: DaySaid[] = [];
  for (const [way, read] of WAYS)
    for (const m of text.matchAll(way)) {
      const [index, end] = [m.index, m.index + m[0].length];
      if (all.some((x) => index < x.end && x.index < end)) continue;
      all.push({
        ...{ weekday: null, month: null, day: null, ahead: null, isNext: false, isThis: false, index, end },
        ...read([...m]),
      });
    }
  all.sort((a, b) => a.index - b.index);
  return all.reduce<DaySaid[]>((joined, x) => {
    const last = joined.at(-1);
    const isOne =
      last?.weekday != null &&
      last.day === null &&
      x.day !== null &&
      /^,? (?:on )?$/u.test(text.slice(last.end, x.index));
    return isOne
      ? [...joined.slice(0, -1), { ...x, weekday: last.weekday, index: last.index }]
      : [...joined, x];
  }, []);
}

const MONTH_DAYS = 31;
const YEAR_DAYS = 365;
const daysTo = (day: Temporal.PlainDate, today: Temporal.PlainDate): number =>
  today.until(day, { largestUnit: 'days' }).days;
/**
 * Whether they can have meant this day, said on that one. A name or a number alone is the next day of it, and not one of a
 * later week, month or year.
 */
export function isOn(d: DaySaid, day: Temporal.PlainDate, today: Temporal.PlainDate): boolean {
  const ahead = daysTo(day, today);
  if (d.ahead !== null) return ahead === d.ahead;
  if (d.weekday !== null && d.weekday !== day.dayOfWeek) return false;
  if (d.day !== null)
    return (
      d.day === day.day &&
      (d.month === null || d.month === day.month) &&
      ahead >= 0 &&
      ahead < (d.month === null ? MONTH_DAYS : YEAR_DAYS)
    );
  return d.isNext ? ahead > 0 && ahead < 14 : ahead >= 0 && ahead < 7;
}
/**
 * The other days that the same words can mean as well. "Tuesday" is the next one for most and the one after it for some, and
 * so is "next Tuesday". A date, "tomorrow" and "this Tuesday" are one day.
 */
export function alsoOn(d: DaySaid, day: Temporal.PlainDate, today: Temporal.PlainDate): Temporal.PlainDate[] {
  if (d.ahead !== null || d.day !== null || d.isThis) return [];
  return [-7, 7]
    .map((days) => day.add({ days }))
    .filter((other) => {
      const ahead = daysTo(other, today);
      return ahead >= (d.isNext ? 1 : 0) && ahead < 14;
    });
}

/** Whether the one says nothing but what the other says too. */
export const isPartOf = (d: DaySaid, whole: DaySaid): boolean =>
  d.ahead === null &&
  !d.isNext &&
  (d.weekday === null || d.weekday === whole.weekday) &&
  (d.month === null || d.month === whole.month) &&
  (d.day === null || d.day === whole.day);
