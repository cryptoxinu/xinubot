import { monthOf } from './dates.ts';

/** A month, a quarter or a week as somebody writes it: `Mar 2024`, `2024-03`, `Q1 24`, `KW 7/2024`, `June`. */
export interface Period {
  grain: 'month' | 'quarter' | 'week' | 'half' | 'weekday';
  /** Null for one of any year. */
  year: number | null;
  n: number;
  /** The year has two digits, so its century is a guess, and `May-13` could be a day. */
  isShort: boolean;
}

const GAP = String.raw`[\s./'’_-]*`;
const YEAR = String.raw`(\d{4}|\d{2})`;
type Make = (m: RegExpExecArray) => { n: number; year?: string } | null;
const FORMS: [Period['grain'], RegExp, Make][] = [
  ['month', /^(\d{4})[-/. ](\d{1,2})$/, (m) => ({ n: Number(m[2]), year: m[1] ?? '' })],
  ['month', /^(\d{4}) ?M(\d{1,2})$/i, (m) => ({ n: Number(m[2]), year: m[1] ?? '' })],
  ['month', /^(\d{1,2})[-/. ](\d{4})$/, (m) => ({ n: Number(m[1]), year: m[2] ?? '' })],
  [
    'month',
    new RegExp(String.raw`^(\p{L}{3,}\.?)${GAP}${YEAR}?$`, 'u'),
    (m) => ({ n: monthOf(m[1] ?? ''), ...(m[2] === undefined ? {} : { year: m[2] }) }),
  ],
  [
    'month',
    new RegExp(String.raw`^${YEAR}${GAP}(\p{L}{3,}\.?)$`, 'u'),
    (m) => ({ n: monthOf(m[2] ?? ''), year: m[1] ?? '' }),
  ],
];
for (const [grain, word, most] of [
  ['quarter', '(?:q|qtr|quarter|quartal|trimestre|trim)', 4],
  ['half', '(?:h|half|halbjahr)', 2],
  ['week', '(?:w|wk|week|kw|woche)', 53],
] as const) {
  const n = most > 9 ? String.raw`(\d{1,2})` : `([1-${most}])`;
  const made = (n: string | undefined, year: string | undefined) => ({
    n: Number(n) <= most ? Number(n) : 0,
    ...(year === undefined || year === '' ? {} : { year }),
  });
  FORMS.push(
    [
      grain,
      new RegExp(`^${word}${GAP}${n}(?:(?:${GAP}|\\s+of\\s+)${YEAR})?$`, 'iu'),
      (m) => made(m[1], m[2]),
    ],
    [grain, new RegExp(`^${YEAR}${GAP}${word}${GAP}${n}$`, 'iu'), (m) => made(m[2], m[1])],
    [
      grain,
      new RegExp(String.raw`^${n}(?:st|nd|rd|th|\.)?\s*${word}(?:${GAP}${YEAR})?$`, 'iu'),
      (m) => made(m[1], m[2]),
    ],
  );
}
const WEEKDAYS = new Map(
  [
    'mon monday mo montag lundi lunes lunedì segunda',
    'tue tues tuesday di dienstag mardi martes martedì terça',
    'wed wednesday mi mittwoch mercredi miércoles mercoledì quarta',
    'thu thur thurs thursday do donnerstag jeudi jueves giovedì quinta',
    'fri friday fr freitag vendredi viernes venerdì sexta',
    'sat saturday sa samstag sonnabend samedi sábado sabato',
    'sun sunday so sonntag dimanche domingo domenica',
  ].flatMap((names, i) => names.split(' ').map((name) => [name, i + 1] as const)),
);

const known = new Map<string, Period | null>();
/** Null for a text that names no period. */
export function periodOf(text: string): Period | null {
  if (text.length > 24) return null;
  let p = known.get(text);
  if (p === undefined) {
    p = read(text.trim());
    if (known.size > 5_000) known.clear();
    known.set(text, p);
  }
  return p;
}
function read(text: string): Period | null {
  for (const [grain, form, make] of FORMS) {
    const m = form.exec(text);
    const made = m === null ? null : make(m);
    if (made === null || made.n < 1 || (grain === 'month' && made.n > 12)) continue;
    const { n, year } = made;
    if (year?.length === 4 && !/^(?:1[89]|2[01])/.test(year)) continue;
    const full =
      year === undefined ? null : Number(year) + (year.length > 2 ? 0 : Number(year) < 69 ? 2000 : 1900);
    return { grain, year: full, n, isShort: year?.length === 2 };
  }
  const day = WEEKDAYS.get(text.toLowerCase().replace(/\.$/, ''));
  return day === undefined ? null : { grain: 'weekday', year: null, n: day, isShort: false };
}

/** Whether two name the same time. `ambiguous`: one names a year and the other none. */
export function isSamePeriod(a: Period, b: Period): boolean | 'ambiguous' {
  if (a.grain !== b.grain || a.n !== b.n) return false;
  if ((a.year === null) !== (b.year === null)) return 'ambiguous';
  return a.year === b.year;
}
export const rankOf = (p: Period): number => (p.year ?? 0) * 100 + p.n;

/**
 * Whether `Mar-24` and its like surely name years: a few numbers in a row over many months, none of which stands at the
 * begin or the end of a month.
 */
export function isSureYear(texts: readonly string[]): boolean {
  const all = texts.flatMap((t) => periodOf(t) ?? []).filter((p) => p.isShort);
  const years = new Set(all.map((p) => (p.year ?? 0) % 100));
  if ([...years].some((y) => y === 0 || y > 31)) return true;
  return (
    new Set(all.map((p) => p.n)).size > 2 && years.size <= 5 && [...years].every((y) => y > 15 && y < 28)
  );
}

/** The place of texts in the order of time, or of the numbers at their end: `Week 2` before `Week 10`. */
export interface Order {
  /** Null when only their letters give an order. */
  rank: ((text: string) => number | null) | null;
  /** Texts that name a time or begin with a number, though the order is that of the letters. */
  unordered: string[];
}
export function orderOf(texts: Iterable<string>): Order {
  const all = [...new Set(texts)];
  const periods = all.map(periodOf);
  const [first] = periods;
  const isTime =
    first != null &&
    periods.every((p) => p?.grain === first.grain && (p.year === null) === (first.year === null));
  if (isTime)
    return {
      rank: (text) => {
        const p = periodOf(text);
        return p === null ? null : rankOf(p);
      },
      unordered: [],
    };
  const numbered = all.map((t) => /^(\D*?)\s*(\d{1,9})$/.exec(t.trim()));
  const front = numbered[0]?.[1]?.toLowerCase();
  if (
    all.length > 1 &&
    front !== undefined &&
    front !== '' &&
    numbered.every((m) => m?.[1]?.toLowerCase() === front)
  )
    return { rank: (text) => Number(/(\d+)\s*$/.exec(text)?.[1] ?? NaN), unordered: [] };
  const isPlain = all.every((t) => /^\d{4}$/.test(t));
  return {
    rank: null,
    unordered: isPlain ? [] : all.filter((t, i) => (periods[i] ?? null) !== null || /^[+-]?\d/.test(t)),
  };
}
