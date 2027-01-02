import { dayIn, instant } from './numbers.ts';

/**
 * Which of some labels came first (R-405). Code knows it in two cases only: each label is a date with its year ("Dec
 * 2026", "2025/26", "KW 51 2026"), or they are months, days of the week or quarters in even steps ("Dec", "Nov",
 * "Oct"). Nothing else has an order, plain numbers and clocks neither: a wrong guess turns a fall into a rise.
 * `Rules/Order.swift` in XinuKit does the same.
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LONG_MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october'],
  ...['november', 'december'],
];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const LONG_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const numbered = (...lists: string[][]): [string, number][] =>
  lists.flatMap((l) => l.map((name, i): [string, number] => [name, i]));

const MONTH = new Map<string, number>([
  ...numbered(MONTHS, LONG_MONTHS),
  ...([
    ['januar', 0],
    ['jänner', 0],
    ['jän', 0],
    ['februar', 1],
    ['märz', 2],
    ['mär', 2],
    ['mrz', 2],
    ['mai', 4],
    ['juni', 5],
    ['juli', 6],
    ['sept', 8],
    ['okt', 9],
    ['oktober', 9],
    ['dez', 11],
    ['dezember', 11],
  ] as const),
]);
const WEEKDAY = new Map<string, number>([
  ...numbered(DAYS, LONG_DAYS, ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so']),
  ...numbered(['montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag']),
  ...([
    ['tues', 1],
    ['thur', 3],
    ['thurs', 3],
    ['sonnabend', 5],
  ] as const),
]);
const WEEK = new Set(['week', 'wk', 'w', 'kw', 'cw', 'woche']);
/** Words that say nothing of when: "1st", "2026 so far". */
const IDLE = new Set(['st', 'nd', 'rd', 'th', 'of', 'so', 'far', 'est', 'bisher']);

/** One label in parts: each is a letter for what it is, with its number. "11 March 2027" is N, M and Y. */
interface Label {
  form: string;
  n: number[];
}

function labelOf(text: string): Label | null {
  const parts =
    text
      // "Dec '26"
      .replace(/(^|\s)['’‘]([0-9]{2})(?![0-9])/g, '$120$2')
      .toLowerCase()
      .normalize('NFC')
      .match(/\p{L}+|[0-9]+/gu) ?? [];
  const out: Label = { form: '', n: [] };
  const put = (kind: string, n: number): void => {
    out.form += kind;
    out.n.push(n);
  };
  for (const [i, part] of parts.entries()) {
    const next = Number(parts[i + 1] ?? NaN);
    const [month, day] = [MONTH.get(part), WEEKDAY.get(part)];
    if (/^[0-9]/.test(part)) {
      if (parts[i - 1] === 'q' && out.form.endsWith('Q')) continue;
      const n = Number(part);
      put(part.length === 4 && n >= 1900 && n < 2100 ? 'Y' : 'N', n);
    } else if (month !== undefined) put('M', month);
    else if (day !== undefined) {
      // The day of the week beside a date says nothing more.
      if (parts.length === 1) put('D', day);
    } else if (part === 'q' && next >= 1 && next <= 4) put('Q', next - 1);
    else if (WEEK.has(part)) put('W', 0);
    else if (!IDLE.has(part)) return null;
  }
  return out.n.length === 0 || out.n.length > 3 ? null : out;
}

/** A place for one label, and after how many the count begins anew; 0 where it never does. */
interface Reading {
  turn: number;
  at: (n: readonly number[]) => number | null;
}
const dated = (year: number, month: number, day: number): number | null =>
  month >= 0 && month < 12 && day >= 1 && day <= 31 ? year * 372 + month * 31 + day - 1 : null;
const readings = (form: string): Reading[] => {
  const [y, m, d] = [form.indexOf('Y'), form.indexOf('M'), form.indexOf('N')];
  const of = (n: readonly number[], i: number): number => n[i] ?? 0;
  switch (form) {
    case 'Y':
      return [{ turn: 0, at: (n) => of(n, 0) }];
    case 'YN':
      // "2025/26" is a season and "2026/11" a month.
      return [
        { turn: 0, at: (n) => (of(n, 1) === (of(n, 0) + 1) % 100 ? of(n, 0) : null) },
        { turn: 0, at: (n) => (of(n, 1) >= 1 && of(n, 1) <= 12 ? of(n, 0) * 12 + of(n, 1) : null) },
      ];
    case 'M':
      return [{ turn: 12, at: (n) => of(n, 0) }];
    case 'MY':
    case 'YM':
      return [{ turn: 0, at: (n) => of(n, y) * 12 + of(n, m) }];
    case 'NMY':
    case 'MNY':
      return [{ turn: 0, at: (n) => dated(of(n, y), of(n, m), of(n, d)) }];
    case 'NNY':
      // "3/11/2027" is a day in March and one in November.
      return [
        { turn: 0, at: (n) => dated(of(n, 2), of(n, 1) - 1, of(n, 0)) },
        { turn: 0, at: (n) => dated(of(n, 2), of(n, 0) - 1, of(n, 1)) },
      ];
    case 'D':
      return [{ turn: 7, at: (n) => of(n, 0) }];
    case 'Q':
      return [{ turn: 4, at: (n) => of(n, 0) }];
    case 'QY':
      return [{ turn: 0, at: (n) => of(n, 1) * 4 + of(n, 0) }];
    case 'YQ':
      return [{ turn: 0, at: (n) => of(n, 0) * 4 + of(n, 1) }];
    case 'WNY':
      return [{ turn: 0, at: (n) => (of(n, 1) >= 1 && of(n, 1) <= 53 ? of(n, 2) * 53 + of(n, 1) : null) }];
    default:
      return [];
  }
};

/** The place of each label among all, or null where they could stand either way. */
function ordered(places: readonly number[], turn: number): number[] | null {
  // Of two rows with one year, either may be the older one.
  if (turn === 0) return new Set(places).size === places.length ? ranks(places) : null;
  const [first = 0, second] = places;
  if (second === undefined) return [0];
  const steps = places.slice(1).map((p, i) => (p - (places[i] ?? 0) + turn) % turn);
  const [step = 0] = steps;
  if (step === 0 || steps.some((s) => s !== step)) return null;
  const there = places.map((_, i) => i);
  const back = there.toReversed();
  if (step === 1) return there;
  if (places.length === 2) {
    // "Jan", "Jun" rise in one year. "Jan", "Dec" may be a year, or a month and the one before it.
    if (second > first) return 2 * step <= turn ? there : null;
    return step === turn - 1 ? back : null;
  }
  const small = Math.min(step, turn - step);
  if (2 * step === turn || (small > 1 && small * steps.length >= turn)) return null;
  return 2 * step < turn ? there : back;
}

const all = <T>(list: readonly (T | null)[]): T[] | null => {
  const found = list.filter((x) => x !== null);
  return found.length === list.length ? found : null;
};

/** The place of each label, 0 for the first in time. Null where they do not say, or where they fit two orders. */
export function placesIn(labels: readonly string[]): number[] | null {
  if (labels.length === 0) return [];
  const days = all(labels.map((l) => dayIn(l)));
  if (days !== null) return ranks(days.map(instant));
  const read = all(labels.map((l) => labelOf(l.replace(/\s*(\([^()]*\)|\*+)\s*$/, '').trim())));
  const [first] = read ?? [];
  if (read === null || first === undefined || read.some((l) => l.form !== first.form)) return null;
  const found = readings(first.form).flatMap(({ turn, at }) => {
    const places = all(read.map((l) => at(l.n)));
    return places === null ? [] : [ordered(places, turn)];
  });
  const [one = null, ...others] = found;
  return others.every((o) => String(o) === String(one)) ? one : null;
}

/** 0 for the first, 1 for the next: two readings that give the same order are one. */
function ranks(places: readonly number[]): number[] {
  const sorted = [...new Set(places)].sort((a, b) => a - b);
  const rank = new Map(sorted.map((p, i) => [p, i]));
  return places.map((p) => rank.get(p) ?? 0);
}
