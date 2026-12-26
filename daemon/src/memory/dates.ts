/** Days in the words of people: read by code, so that no model has to be believed about a date. */

const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october'],
  ...['november', 'december'],
];
const SHORT = MONTHS.map((m) => m.slice(0, 3));
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTH = `(?:${MONTHS.join('|')}|${SHORT.join('|')}|sept)`;
const SEASONS: Readonly<Record<string, readonly [number, number]>> = {
  ...{ spring: [3, 5], summer: [6, 8], autumn: [9, 11], fall: [9, 11] },
};

export interface Range {
  from: string;
  to: string;
}
export type Day = string;

/** The calendar day of a moment, `2027-03-01`. */
export const dayIn = (at: number, zone: string): Day =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).toPlainDate().toString();
export const startOf = (day: Day, zone: string): number =>
  Temporal.PlainDate.from(day).toZonedDateTime(zone).epochMilliseconds;
/** The first moment after a day. On two days of a year that is not 24 hours after its first. */
export const endOf = (day: Day, zone: string): number => startOf(plus(day, 1), zone);
const plus = (day: Day, days: number): Day => Temporal.PlainDate.from(day).add({ days }).toString();

const monthNo = (name: string): number => SHORT.indexOf(name.toLowerCase().slice(0, 3)) + 1;
function made(year: number, month: number, day: number): Day | null {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' }).toString();
  } catch {
    return null;
  }
}

const RELATIVE = new RegExp(
  `\\b(?:(?<word>day after tomorrow|tomorrow|today|tonight|yesterday)|(?<which>next|this|on|by|last) (?<day>${DAYS.join('|')})(?! of\\b)|in (?<n>\\d{1,3}) (?<unit>days?|weeks?))\\b`,
  'giu',
);
const FIXED = new RegExp(
  `\\b(?:(?<iso>\\d{4}-\\d{2}-\\d{2})|(?<d1>\\d{1,2})(?:st|nd|rd|th)?(?: of)? (?<m1>${MONTH})\\b\\.?(?:,? (?<y1>\\d{4}))?|(?<m2>${MONTH})\\.? (?<d2>\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (?<y2>\\d{4}))?)`,
  'giu',
);

/**
 * Days that hang on the day on which they are said become that day: "tomorrow" is `2027-03-02`. "The last Friday of the
 * month" is no such day.
 */
export function absolute(text: string, today: Day): string {
  return text.replace(RELATIVE, (...a) => {
    const g = a.at(-1) as Record<string, string | undefined>;
    const said = a[0];
    const word = g['word']?.toLowerCase();
    if (word !== undefined)
      return plus(today, { yesterday: -1, today: 0, tonight: 0, tomorrow: 1 }[word] ?? 2);
    if (g['n'] !== undefined)
      return plus(today, Number(g['n']) * (g['unit']?.toLowerCase().startsWith('w') === true ? 7 : 1));
    const which = (g['which'] ?? '').toLowerCase();
    const wanted = DAYS.indexOf((g['day'] ?? '').toLowerCase()) + 1;
    const now = Temporal.PlainDate.from(today).dayOfWeek;
    const ahead = (wanted - now + 7) % 7;
    // "This Friday" said on a Friday is that very day; the next one and the last one are not.
    const days = which === 'last' ? ahead - 7 : which === 'next' ? ahead || 7 : ahead;
    const day = plus(today, days);
    return which === 'on' || which === 'by' ? `${said.slice(0, 2)} ${day}` : day;
  });
}

/** Every day with a month in it, in one form. A day without a year is the next one from today, of a birthday too. */
export function withIsoDays(text: string, today: Day, year = true): string {
  return absolute(text, today).replace(FIXED, (...a) => {
    const g = a.at(-1) as Record<string, string | undefined>;
    const said = a[0];
    if (g['iso'] !== undefined) return g['iso'];
    const month = monthNo(g['m1'] ?? g['m2'] ?? '');
    const day = Number(g['d1'] ?? g['d2']);
    const given = g['y1'] ?? g['y2'];
    if (given !== undefined) return made(Number(given), month, day) ?? said;
    if (!year) return made(2000, month, day)?.slice(5) ?? said;
    const now = Number(today.slice(0, 4));
    const next = made(now, month, day);
    return (next !== null && next >= today ? next : (made(now + 1, month, day) ?? next)) ?? said;
  });
}

const AT = `(?:(?<y>\\d{4})-(?<mo>\\d{2})(?:-(?<d>\\d{2}))?|(?:(?<d2>\\d{1,2})(?:st|nd|rd|th)? )?(?<m2>${MONTH})\\b\\.?(?:,? (?<y2>\\d{4}))?|(?<y3>(?:19|20)\\d{2}))(?![\\d-])`;
const SINCE = new RegExp(`\\b(?:in|on|since|from|as of|back in) (?:early |late |mid-?)?${AT}`, 'iu');
const UNTIL = new RegExp(`\\b(?:until|till|up to|through) (?:early |late |mid-?)?${AT}`, 'iu');
const ONLY_WHEN = new RegExp(
  `^(?:(?:and|but|only|in|on|since|from|as of|back|until|till|up to|through|early|late|mid|the|of|\\d+(?:st|nd|rd|th)?|${MONTH})(?![\\p{L}\\p{N}])|[^\\p{L}\\p{N}])+$`,
  'iu',
);
/** Whether a part of a sentence says nothing but a time: ", until May 2026". */
export const saysOnlyWhen = (text: string): boolean => ONLY_WHEN.test(text);
const PAST = /(?<!\p{L})(?:was|were|had|did|went|ran|used to|\p{L}{2,}ed)(?!\p{L})/iu;
const PRESENT = /(?<!\p{L})(?:is|are|am|will|stays?|works?|lives?)(?!\p{L})|['’](?:s|re|m|ll)(?!\p{L})/iu;
/**
 * Since when something is so, and until when it was, as far as the words say: only days that lie behind us, as anything
 * else is a plan. A month begins with its first day. "She is away until August" speaks of the next one.
 */
export function statedTimes(text: string, today: Day): { from?: Day; to?: Day } {
  const isOver = PAST.test(text) && !PRESENT.test(text);
  const goesOn = /(?<!\p{L})(?:is|are|am|will|stays?|works?|lives?)(?!\p{L})|['’](?:re|m|ll)(?!\p{L})/iu.test(
    text,
  );
  const read = (what: RegExp): Day | undefined => {
    const g = what.exec(text)?.groups;
    if (g === undefined) return undefined;
    const named = g['m2'];
    const month = named === undefined ? Number(g['mo'] ?? 1) : monthNo(named);
    const day = Number(g['d'] ?? g['d2'] ?? 1);
    const given = g['y'] ?? g['y2'] ?? g['y3'];
    const now = Number(today.slice(0, 4));
    const of = (year: number): Day | null => made(year, month, day);
    if (what === UNTIL && (given === undefined ? !isOver : goesOn)) return undefined;
    // A month without a year is the last one that there was.
    const last =
      given === undefined ? [of(now), of(now - 1)].find((d) => d !== null && d <= today) : of(Number(given));
    return last === null || last === undefined || last > today ? undefined : last;
  };
  const [from, to] = [read(SINCE), read(UNTIL)];
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/** The first day that a text names. */
export const firstDay = (text: string, today: Day): Day | null =>
  /\b\d{4}-\d{2}-\d{2}\b/.exec(withIsoDays(text, today))?.[0] ?? null;

/** The months by their names in the languages in which most owners write. */
const MONTH_OF = new Map(
  ['en', 'de', 'es', 'fr', 'it', 'pt', 'nl'].flatMap((language) =>
    MONTHS.map((_, n): [string, number] => [
      Temporal.PlainDate.from({ year: 2000, month: n + 1, day: 1 })
        .toLocaleString(language, { month: 'long' })
        .toLowerCase(),
      n + 1,
    ]),
  ),
);
/** The months that a text speaks of, by their names and by its days. "May" and "March" count with a capital or after "in". */
export function monthsIn(text: string, today: Day = '2000-01-01'): Set<number> {
  const named = [...text.matchAll(/(?<!\p{L})(?:(in|im|for|en|by) )?(\p{L}{3,})(?!\p{L})/giu)].flatMap(
    ([, before, word = '']) =>
      /^(?:may|march|mai|mars)$/.test(word) && before === undefined
        ? []
        : (MONTH_OF.get(word.toLowerCase()) ?? []),
  );
  const days = withIsoDays(text, today).match(/\d{4}-\d{2}(?=-\d{2})/g) ?? [];
  return new Set([...named, ...days.map((d) => Number(d.slice(5)))]);
}
/** Whether two texts, each with the day on which it was said, speak of different months. */
export function isOtherMonth(a: string, today: Day, b: string, then: Day): boolean {
  const [one, two] = [monthsIn(a, today), monthsIn(b, then)];
  return one.size > 0 && two.size > 0 && ![...one].some((m) => two.has(m));
}

/** The words by which people ask for a time: `2026-05 May spring 2026`. */
export function whenWords(day: Day): string {
  const month = Number(day.slice(5, 7));
  const season = Object.entries(SEASONS).find(([, [a, b]]) => month >= a && month <= b)?.[0] ?? 'winter';
  return `${day} ${MONTHS[month - 1] ?? ''} ${day.slice(0, 4)} ${season}`;
}

const spanOf = (year: number, a: number, b = a): Range => ({
  from: `${year}-${String(a).padStart(2, '0')}-01`,
  to: Temporal.PlainYearMonth.from({ year, month: b }).toPlainDate({ day: 31 }).toString(),
});

/** The time that a question asks about, when it names one that lies behind us. */
export function rangeIn(text: string, today: Day): Range | null {
  const t = text.toLowerCase();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (/\blast month\b/.test(t)) return month === 1 ? spanOf(year - 1, 12) : spanOf(year, month - 1);
  if (/\blast year\b/.test(t)) return spanOf(year - 1, 1, 12);
  if (/\blast week\b/.test(t)) return { from: plus(today, -14), to: today };
  if (/\byesterday\b/.test(t)) return { from: plus(today, -1), to: plus(today, -1) };
  const s = /\b(?:last|this|in the|in) (spring|summer|autumn|fall)(?: of)?(?: (\d{4}))?\b/.exec(t);
  if (s !== null) {
    const [a, b] = SEASONS[s[1] ?? ''] ?? [1, 12];
    return spanOf(s[2] === undefined ? (month > b ? year : year - 1) : Number(s[2]), a, b);
  }
  const m = new RegExp(`\\b(?:in|last|since) (${MONTHS.join('|')})(?: (\\d{4}))?\\b`).exec(t);
  if (m === null) return null;
  const wanted = monthNo(m[1] ?? '');
  return spanOf(m[2] === undefined ? (wanted < month ? year : year - 1) : Number(m[2]), wanted);
}
