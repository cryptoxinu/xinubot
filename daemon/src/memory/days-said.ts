import type { Day } from './dates.ts';

// Whether a text names a day or an hour that a model says it has read there. It is asked of the text with the answer in
// hand, so a day that can be read in two ways, such as 03/04/2027, fits both.

const LANGUAGES = ['en', 'de', 'es', 'fr', 'it', 'pt', 'nl'];
/** So far ahead a day without a year can lie. */
const MOST_AHEAD = 330;

const plain = (text: string): string => text.normalize('NFKC').toLowerCase();
const escaped = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The names of each month, long and short, in the languages in which most bookings come. */
const MONTHS: readonly string[] = Array.from({ length: 12 }, (_, n) => {
  const day = Temporal.PlainDate.from({ year: 2000, month: n + 1, day: 1 });
  const names = LANGUAGES.flatMap((language) =>
    (['long', 'short'] as const).map((month) =>
      plain(day.toLocaleString(language, { month })).replace(/\.$/, ''),
    ),
  );
  const all = [...new Set([...names, ...(n === 8 ? ['sept'] : [])])].sort((a, b) => b.length - a.length);
  return `(?:${all.map(escaped).join('|')})`;
});
const ANY_MONTH = `(?:${MONTHS.join('|')})`;
const ORDINAL = '(?:st|nd|rd|th|er|º|\\.)?';
const YEAR = '(?:(?:,|\\.)?\\s+(?:de\\s+)?((?:19|20)\\d{2}))?';
const dayFirst = (day: string, month: string): string =>
  `(?<![\\d.:])${day}${ORDINAL}(?:\\s+(?:de|of))?[\\s-]*${month}(?!\\p{L})${YEAR}`;
const monthFirst = (day: string, month: string): string =>
  `(?<!\\p{L})${month}\\.?\\s+${day}${ORDINAL}(?![\\d:])${YEAR}`;

const ANY_DAY = new RegExp(
  [
    ...['\\d{4}-\\d{2}-\\d{2}', '(?<!\\d)\\d{1,2}([./-])\\d{1,2}\\1(?:20)?\\d{2}(?!\\d)'],
    ...[dayFirst('\\d{1,2}', ANY_MONTH), monthFirst('\\d{1,2}', ANY_MONTH)],
  ].join('|'),
  'iu',
);
/** Whether any day at all stands there. */
export const namesSomeDay = (text: string): boolean => ANY_DAY.test(plain(text));

/** Whether this day stands there. One that is written without a year has to be the next of its kind after `from`. */
export function namesDay(text: string, day: Day, from: Day): boolean {
  const all = plain(text);
  const { year, month, day: n } = Temporal.PlainDate.from(day);
  if (all.includes(day)) return true;
  const [d, m, y] = [`0?${n}`, `0?${month}`, `(?:${year}|${String(year).slice(2)})`];
  const numbers = `(?<!\\d)(?:${d}([./-])${m}\\1${y}|${m}(/)${d}\\2${y}|${year}([./])${m}\\3(?:${d}))(?!\\d)`;
  if (new RegExp(numbers, 'u').test(all)) return true;
  const name = MONTHS[month - 1] ?? '';
  const ahead = Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(day), {
    largestUnit: 'day',
  }).days;
  const isNext = ahead >= -1 && ahead <= MOST_AHEAD;
  return [dayFirst(d, name), monthFirst(d, name)].some((form) =>
    [...all.matchAll(new RegExp(form, 'giu'))].some((found) =>
      found[1] === undefined ? isNext : Number(found[1]) === year,
    ),
  );
}

/** Whether this month, 1 to 12, is named there. */
export const namesMonth = (text: string, month: number): boolean =>
  new RegExp(`(?<!\\p{L})${MONTHS[month - 1] ?? '(?!)'}(?!\\p{L})`, 'u').test(plain(text));
/** Whether this day of the week, 1 for Monday, is named there. */
export function namesWeekday(text: string, weekday: number): boolean {
  // The 3rd of January 2000 was a Monday.
  const day = Temporal.PlainDate.from('2000-01-02').add({ days: weekday });
  const names = LANGUAGES.map((language) => plain(day.toLocaleString(language, { weekday: 'long' })));
  return new RegExp(`(?<!\\p{L})(?:${names.map(escaped).join('|')})s?(?!\\p{L})`, 'u').test(plain(text));
}

/** Whether this time of the day, `14:05`, stands there, on a clock of 24 hours or of twice twelve. */
export function namesTime(text: string, time: string): boolean {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const all = plain(text);
  const minutes = String(minute).padStart(2, '0');
  const long = `(?<![\\d:.])0?${hour}(?:[:.h]\\s?)${minutes}(?!\\.?\\d)(?!\\s?[ap]\\.?m)`;
  const bare = `(?<![\\d:.])${String(hour).padStart(2, '0')}${minutes}(?:\\s?(?:h|hrs|hours|uhr))(?!\\p{L})`;
  const whole = minute === 0 ? `|(?<![\\d:.])0?${hour}\\s?(?:h|uhr)(?![\\p{L}\\d])` : '';
  const half = hour < 12 ? 'a' : 'p';
  const after = minute === 0 ? '(?:[:.]00)?' : `[:.]${minutes}`;
  const short = `(?<![\\d:.])0?${hour % 12 === 0 ? 12 : hour % 12}${after}\\s?${half}\\.?m`;
  const noon = minute === 0 && hour === 12 ? '|(?<!\\p{L})noon(?!\\p{L})' : '';
  return new RegExp(`${long}|${bare}${whole}|${short}${noon}`, 'u').test(all);
}
