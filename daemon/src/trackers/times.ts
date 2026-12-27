/** A time that a text names, as far as it names it. */
export interface Time {
  kind: 'day' | 'month' | 'quarter' | 'half' | 'year' | 'unclear';
  year?: number;
  /** Of a month, a quarter or a half. Of a day its month. */
  n?: number;
  day?: number;
  /** "as of November" says how new something is, and not for which time it holds. */
  asOf?: true;
  relative?: true;
  from: number;
  to: number;
}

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
const DAY = '(?<day>[12]\\d|3[01]|0?[1-9])(?!\\d)';
const NTH = [
  'first|1st|erste[ns]?',
  'second|2nd|zweite[ns]?',
  'third|3rd|dritte[ns]?',
  'fourth|4th|vierte[ns]?',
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
    ['quarter', `(?<![\\p{L}\\d])[Qq](?<number>[1-4])(?:[ /-]?${YEAR})?(?![\\p{L}\\d])`],
    ['quarter', `(?<!\\d)${YEAR}[ /-]?[Qq](?<number>[1-4])(?!\\d)`],
    ...NTH.map((n, i) => [
      'quarter',
      `(?<!\\p{L})(?<is${i + 1}>${n}|${i + 1}\\.) [Qq]uart(?:er|al)(?:(?: of)? ${YEAR})?`,
    ]),
    ['half', `(?<![\\p{L}\\d])[Hh](?<number>[12])(?:[ /-]?${YEAR})?(?![\\p{L}\\d])`],
    ['month', `(?<!\\p{L})${AS_OF}${MONTH}(?:,? ${YEAR})?`],
    ['year', `(?<![\\p{L}\\d.,-])(?:FY ?)?${YEAR}(?![\\p{L}%$€£]|[.,]\\d)`],
  ] as [Time['kind'], string][]
).map(([kind, form]) => [kind, new RegExp(form, 'gu')]);
/** The time of a day is no figure, and says nothing of one. */
const CLOCK = /(?<!\d)\d{1,2}(?::\d\d){1,2}(?:\s?[ap]m\b)?|(?<![\d.,])\d{1,2}\s?[ap]\.?m\b\.?/giu;
const WHICH = MONTHS.map((m) => new RegExp(`^(?:${m})$`, 'u'));

const blank = (text: string, from: number, to: number): string =>
  text.slice(0, from) + ' '.repeat(to - from) + text.slice(to);

const RELATIVE =
  /(?<!\p{L})(?:(today|yesterday|tomorrow|heute|gestern|morgen)|(this|last|next|past|previous|current|diese[nrsm]?|letzte[nrsm]?|vorige[nrsm]?|nächste[nrsm]?)\s+(month|quarter|half(?: year)?|year|week|monats?|quartals?|halbjahr(?:es)?|jahr(?:es)?|woche))(?!\p{L})/giu;

/** Only whole calendar periods have a definite meaning. A rolling month or an unsupported week stays open. */
function relative(m: RegExpMatchArray, today: string): Time {
  const from = m.index ?? 0;
  const span = { from, to: from + m[0].length, relative: true } as const;
  const [, day, when = '', unit = ''] = m;
  if (/^past$/i.test(when) || /^(week|woche)$/i.test(unit)) return { ...span, kind: 'unclear' };
  const offset = /^(last|previous|letzte|vorige|yesterday|gestern)/i.test(day ?? when)
    ? -1
    : /^(next|nächste|tomorrow|morgen)/iu.test(day ?? when)
      ? 1
      : 0;
  const now = Temporal.PlainDate.from(today);
  if (day !== undefined) {
    const d = now.add({ days: offset });
    return { ...span, kind: 'day', year: d.year, n: d.month, day: d.day };
  }
  const kind = /^mo/i.test(unit)
    ? 'month'
    : /^q/i.test(unit)
      ? 'quarter'
      : /^h/i.test(unit)
        ? 'half'
        : 'year';
  const months = { month: 1, quarter: 3, half: 6, year: 12 }[kind];
  const d = now.add({ months: months * offset });
  return { ...span, kind, year: d.year, ...(kind === 'year' ? {} : { n: Math.ceil(d.month / months) }) };
}

export function relativePeriod(period: string, today: string): Time | null {
  const [m] = period.trim().matchAll(RELATIVE);
  return m !== undefined && m[0] === period.trim() ? relative(m, today) : null;
}

/**
 * The times that a text names, and the text without them, in which everything still stands where it stood. `counts`: a word
 * that says what a number before it counts, so "2026 customers" is no year.
 */
export function timesIn(
  text: string,
  counts: (word: string) => boolean = () => false,
  today?: string,
): { times: Time[]; rest: string } {
  const times: Time[] = [];
  let rest = text;
  for (const m of text.matchAll(RELATIVE)) {
    const time: Time =
      today === undefined
        ? { kind: 'unclear', from: m.index, to: m.index + m[0].length }
        : relative(m, today);
    if (/\b(?:as of|as at|stand)\s+$/iu.test(text.slice(Math.max(0, time.from - 12), time.from)))
      time.asOf = true;
    times.push(time);
    rest = blank(rest, time.from, time.to);
  }
  for (const [kind, form] of FORMS)
    for (const m of rest.matchAll(form)) {
      const [from, to] = [m.index, m.index + m[0].length];
      if (kind === 'year' && counts(/^\s+([\p{L}-]+)/u.exec(rest.slice(to))?.[1]?.toLowerCase() ?? ''))
        continue;
      const { month, year, day, number, since } = m.groups ?? {};
      const nth = [1, 2, 3, 4].find((i) => m.groups?.[`is${i}`] !== undefined);
      const n =
        number ?? nth ?? (month === undefined ? undefined : WHICH.findIndex((w) => w.test(month)) + 1);
      times.push({
        ...{ kind, from, to },
        ...(year === undefined ? {} : { year: Number(year) }),
        ...(n === undefined ? {} : { n: Number(n) }),
        ...(day === undefined ? {} : { day: Number(day) }),
        ...(since === undefined ? {} : { asOf: true }),
      });
      rest = blank(rest, from, to);
    }
  for (const m of rest.matchAll(CLOCK)) rest = blank(rest, m.index, m.index + m[0].length);
  return { times: times.sort((a, b) => a.from - b.from), rest };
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
  // The names of the months are told by their first letter, and a period may be typed in small ones.
  const own = timesIn(period.replace(/(?<!\p{L})\p{Ll}/gu, (c) => c.toUpperCase())).times;
  if (said.relative && own.length !== 1) return false;
  return own.some((x) => x.kind === said.kind && x.n === said.n && x.day === said.day && sameYear(x.year));
}
