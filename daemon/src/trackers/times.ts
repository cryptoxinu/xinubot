import { LEFT, PHRASES, type Time, isPartOf, isPrevious } from './time-phrases.ts';

export type { Time };

const MONTHS: readonly string[] = [
  ...['Jan(?:uary|uar)?', 'Feb(?:ruary|ruar)?', 'M(?:ar(?:ch)?|ärz)', 'Apr(?:il)?', 'Ma[yi]', 'June?|Juni'],
  ...[
    'July?|Juli',
    'Aug(?:ust)?',
    'Sept?(?:ember)?',
    '[OÖ][ck]t(?:ober)?',
    'Nov(?:ember)?',
    'De[cz](?:ember)?',
  ],
];
const MONTH = `(?<month>${MONTHS.join('|')})(?!\\p{L})\\.?`;
const YEAR = '(?<year>(?:19|20)\\d\\d)(?!\\d)';
/** "Nov '26", "Q4/26": only behind a mark, or 26 is a number of something. */
const ANY_YEAR = "(?<year>(?:19|20)\\d\\d|(?<=[/-])\\d\\d|['’]\\d\\d)(?!\\d|%|[.,]\\d)";
const DAY = '(?<day>[12]\\d|3[01]|0?[1-9])(?!\\d)';
const NTH = [
  '[Ff]irst|1st|[Ee]rste[nsrm]?',
  '[Ss]econd|2nd|[Zz]weite[nsrm]?',
  '[Tt]hird|3rd|[Dd]ritte[nsrm]?',
  '[Ff]ourth|4th|[Vv]ierte[nsrm]?',
];
const AS_OF = '(?<since>(?:[Aa]s (?:of|at)|[Aa]t the end of|[Ee]nd of|[Pp]er|[Ss]tand|[Ee]nde) (?:the )?)?';

const FORMS: readonly [Time['kind'], RegExp][] = (
  [
    ['day', `(?<!\\d)${YEAR}-(?<number>0[1-9]|1[0-2])-${DAY}`],
    ['month', `(?<![\\d-])${YEAR}-(?<number>0[1-9]|1[0-2])(?![\\d-])`],
    ['day', `(?<![\\d.])${DAY}\\.\\s?(?<number>1[0-2]|0?[1-9])\\.\\s?${YEAR}`],
    // Nobody can tell the month of 3/4/2026 from its day.
    ['unclear', '(?<![\\d/])\\d{1,2}/\\d{1,2}(?:/(?:\\d\\d){1,2})?(?![\\d/])'],
    ['day', `(?<![\\d.,])${DAY}(?:st|nd|rd|th|\\.)?(?: of)? ${MONTH}(?:,? ${YEAR})?`],
    ['day', `(?<!\\p{L})${MONTH} ${DAY}(?:st|nd|rd|th)?(?![\\p{L}%]|[.,]\\d)(?:,? ${YEAR})?`],
    // "2025/26" is a year of the books, and no year of the calendar.
    ['unclear', '(?<![\\p{L}\\d.,-])(?:FY ?)?(?:19|20)\\d\\d[/–-](?:(?:19|20)\\d\\d|\\d\\d)(?![\\d-])'],
    ['quarter', `(?<![\\p{L}\\d])[Qq](?<number>[1-4])(?:[ /-]?${ANY_YEAR})?(?![\\p{L}\\d])`],
    ['quarter', `(?<![\\p{L}\\d.,])(?<number>[1-4])Q(?:[ /-]?${ANY_YEAR})?(?![\\p{L}\\d])`],
    ['quarter', `(?<!\\d)${YEAR}[ /-]?[Qq](?<number>[1-4])(?!\\d)`],
    ...NTH.map((n, i) => [
      'quarter',
      `(?<!\\p{L})(?<is${i + 1}>${n}|${i + 1}\\.)[ -][Qq]uart(?:er|als?)(?:(?: of)? ${YEAR})?`,
    ]),
    ['half', `(?<![\\p{L}\\d])[Hh](?<number>[12])(?:[ /-]?${ANY_YEAR})?(?![\\p{L}\\d])`],
    ['half', `(?<![\\p{L}\\d.,])(?<number>[12])H(?:[ /-]?${ANY_YEAR})?(?![\\p{L}\\d])`],
    ...NTH.slice(0, 2).map((n, i) => [
      'half',
      `(?<!\\p{L})(?<is${i + 1}>${n}|${i + 1}\\.)[ -](?:half(?:[ -]year)?|Halbjahr(?:e?s)?)(?!\\p{L})(?:(?: of)? ${YEAR})?`,
    ]),
    ['month', `(?<!\\p{L})${AS_OF}${MONTH}(?:(?:,? |[/-]|(?=['’]))${ANY_YEAR})?`],
    ['year', "(?<![\\p{L}\\d])(?:FY|GJ|CY)[ '’/-]?(?<year>\\d\\d)(?![\\d%]|[.,]\\d)"],
    ['year', `(?<![\\p{L}\\d.,-])(?:(?:FY|GJ|CY) ?)?${YEAR}(?![\\p{L}%$€£]|[.,]\\d)`],
  ] as [Time['kind'], string][]
).map(([kind, form]) => [kind, new RegExp(form, 'gu')]);
/** The time of a day is no figure, and says nothing of one. */
const CLOCK = /(?<!\d)\d{1,2}(?::\d\d){1,2}(?:\s?[ap]m\b)?|(?<![\d.,])\d{1,2}\s?[ap]\.?m\b\.?/giu;
const WHICH = MONTHS.map((m) => new RegExp(`^(?:${m})$`, 'u'));

/** The names of the months are told by their first letter, and a period may be typed in small ones. */
const capital = (period: string): string => period.replace(/(?<!\p{L})\p{Ll}/gu, (c) => c.toUpperCase());
const blank = (text: string, from: number, to: number): string =>
  text.slice(0, from) + ' '.repeat(to - from) + text.slice(to);

/** A phrase that is one whole period, as "last month". Null for anything else, a phrase that nobody can tell among it. */
export function relativePeriod(period: string, today: string): Time | null {
  const said = period.trim();
  const { times } = timesIn(said, { today });
  const [time] = times;
  return times.length === 1 && time?.relative === true && time.from === 0 && time.to === said.length
    ? time
    : null;
}

const NAMES = 'January February March April May June July August September October November December'.split(
  ' ',
);
/** One name for each period, however it was said. Null where nobody can tell which one it is. */
export function nameOf(time: Time, today?: string): string | null {
  const { kind, n, day } = time;
  if (kind === 'unclear' || (n === undefined && kind !== 'year')) return null;
  const length = kind === 'quarter' ? 3 : kind === 'half' ? 6 : 1;
  const [year, month] = (today ?? '').split('-').map(Number);
  // "In November" is the last one that has begun.
  const last =
    year === undefined || month === undefined || n === undefined
      ? undefined
      : (n - 1) * length < month
        ? year
        : year - 1;
  const of = time.year ?? last;
  if (of === undefined || (time.asOf === true && kind !== 'day')) return null;
  if (kind === 'year') return String(of);
  if (kind === 'quarter') return `Q${n} ${of}`;
  if (kind === 'half') return `H${n} ${of}`;
  const name = `${NAMES[(n ?? 1) - 1]} ${of}`;
  return kind === 'day' ? `${day} ${name}` : name;
}
/** "Nov 2026" and "last month" as "November 2026". What is not one whole period stays as it was typed. */
export function periodName(period: string, today?: string): string {
  const said = period.trim();
  const { times } = timesIn(capital(said), { today });
  const [time] = times;
  const isWhole = times.length === 1 && time?.from === 0 && time.to === said.length;
  return (isWhole ? nameOf(time, today) : null) ?? said;
}

interface Reading {
  /** A word that says what a number before it counts, so "2026 customers" is no year. */
  counts?: (word: string) => boolean;
  today?: string | undefined;
  /** Where something has a name of its own. "Monthly active users" names no month. */
  names?: readonly { from: number; to: number }[];
}
const numberOf = (year: string): number => {
  const n = Number(year.replace(/^['’]/u, ''));
  return n < 100 ? 2000 + n : n;
};
const AS_OF_IT = /(?<!\p{L})(?:as of|as at|stand)\s+$/iu;
/** What may stand between "the year" and 2025, and between Monday and its day. */
const ITS_NAME = /^,?\s+(?:(?:of|the|den|dem)\s+)?$/iu;
/** "The first half of the year". */
const OF_IT = /^\s+(?:of the|des)\s+$/iu;

/**
 * The times that a text names, and the text without them, in which everything still stands where it stood. Words of time
 * that make no period which can be told are `unclear`, and never nothing: a figure with no time beside it is the newest.
 */
export function timesIn(
  text: string,
  { counts = () => false, today, names = [] }: Reading = {},
): { times: Time[]; rest: string } {
  const times: Time[] = [];
  let rest = text;
  const isName = (from: number, to: number): boolean => names.some((n) => n.from < to && n.to > from);
  for (const { form, read } of PHRASES)
    for (const m of rest.matchAll(form)) {
      const [from, to] = [m.index, m.index + m[0].length];
      if (isName(from, to)) continue;
      times.push({
        ...read(m, today),
        from,
        to,
        ...(AS_OF_IT.test(text.slice(0, from)) ? { asOf: true } : {}),
      });
      rest = blank(rest, from, to);
    }
  for (const [kind, form] of FORMS)
    for (const m of rest.matchAll(form)) {
      const [from, to] = [m.index, m.index + m[0].length];
      if (isName(from, to)) continue;
      if (kind === 'year' && counts(/^\s+([\p{L}-]+)/u.exec(rest.slice(to))?.[1]?.toLowerCase() ?? ''))
        continue;
      const { month, year, day, number, since } = m.groups ?? {};
      const nth = [1, 2, 3, 4].find((i) => m.groups?.[`is${i}`] !== undefined);
      const n =
        number ?? nth ?? (month === undefined ? undefined : WHICH.findIndex((w) => w.test(month)) + 1);
      times.push({
        ...{ kind, from, to },
        ...(year === undefined ? {} : { year: numberOf(year) }),
        ...(n === undefined ? {} : { n: Number(n) }),
        ...(day === undefined ? {} : { day: Number(day) }),
        ...(since === undefined ? {} : { asOf: true }),
      });
      rest = blank(rest, from, to);
    }
  const dated = [...times];
  let left = rest;
  for (const { form, read } of LEFT)
    for (const m of left.matchAll(form)) {
      const [from, to] = [m.index, m.index + m[0].length];
      const said = read(m, today);
      const words = m[0].toLowerCase().split(/[\s-]+/u);
      if (isName(from, to) || words.some((w) => counts(w))) continue;
      const next = dated.find((x) => x.from >= to && ITS_NAME.test(text.slice(to, x.from)));
      const isFiscal = m.groups?.['fiscal'] !== undefined;
      const isIts =
        next !== undefined &&
        (next.kind === said.kind ||
          (isFiscal && next.kind === 'year') ||
          (said.short === true && next.kind === 'day'));
      const isWhole = dated.some((x) => x.to <= from && OF_IT.test(text.slice(x.to, from)));
      if (!isIts && !isWhole) times.push({ ...said, from, to });
      left = blank(left, from, to);
    }
  const first = Math.min(...dated.filter((x) => x.relative !== true).map((x) => x.from));
  const told = times.map((x): Time => {
    const isOpen = isPartOf(text, x) || (first < x.from && isPrevious(text.slice(x.from, x.to)));
    return isOpen ? { kind: 'unclear', from: x.from, to: x.to } : x;
  });
  for (const m of rest.matchAll(CLOCK)) rest = blank(rest, m.index, m.index + m[0].length);
  return { times: told.sort((a, b) => a.from - b.from), rest };
}

/** Whether what is said of a time is true of a figure for `period` that is as new as `asOf`. */
export function isOf(said: Time, { period, asOf }: { period: string; asOf: string }): boolean {
  const [year, month, day] = asOf.split('-').map(Number);
  const sameYear = (y: number | undefined): boolean => said.year === undefined || said.year === y;
  if (said.kind === 'unclear') return false;
  if (said.kind === 'day' && (!said.relative || said.asOf))
    return said.day === day && said.n === month && sameYear(year);
  if (said.asOf === true) {
    if (month === undefined || !sameYear(year)) return false;
    if (said.kind === 'year') return true;
    const span = said.kind === 'quarter' ? 3 : said.kind === 'half' ? 6 : 1;
    return said.n === Math.ceil(month / span);
  }
  const own = timesIn(capital(period)).times;
  if (said.relative && own.length !== 1) return false;
  return own.some(
    (x) =>
      x.kind === said.kind &&
      (said.n === undefined || x.n === said.n) &&
      x.day === said.day &&
      sameYear(x.year),
  );
}
