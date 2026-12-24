import { dayIn, instant } from './numbers.ts';

/**
 * Which of some labels came first: "Dec 2026", "März", "2025", "Fri", "Q4", "KW 51", "22:30". `Rules/Order.swift` in
 * XinuKit does the same. A month without its year turns into the next year only where the labels leave no other way.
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
const HALF = new Map([
  ['am', 0],
  ['pm', 12],
]);

/** One label in parts: each is a letter for what it is, with its number. "11 March 2027" is N, M and Y. */
interface Label {
  form: string;
  n: number[];
}

function labelOf(text: string): Label | null {
  const parts =
    text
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
const inYear = (month: number, day: number): number | null =>
  month >= 0 && month < 12 && day >= 1 && day <= 31 ? month * 31 + day - 1 : null;
const dated = (year: number, month: number, day: number): number | null => {
  const at = inYear(month, day);
  return at === null ? null : (year < 100 ? 2000 + year : year) * 372 + at;
};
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
    case 'NMN':
      return [{ turn: 0, at: (n) => dated(of(n, 2), of(n, 1), of(n, 0)) }];
    case 'NM':
      return [{ turn: 372, at: (n) => inYear(of(n, 1), of(n, 0)) }];
    case 'MN':
      // "Dec 25" is a day to one writer and a year to another.
      return [
        { turn: 372, at: (n) => inYear(of(n, 0), of(n, 1)) },
        { turn: 0, at: (n) => (of(n, 1) < 100 ? of(n, 1) * 12 + of(n, 0) : null) },
      ];
    case 'NN':
      // "3/11" is a day in March and one in November.
      return [
        { turn: 372, at: (n) => inYear(of(n, 1) - 1, of(n, 0)) },
        { turn: 372, at: (n) => inYear(of(n, 0) - 1, of(n, 1)) },
      ];
    case 'NNY':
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
    case 'WN':
      return [{ turn: 52, at: (n) => (of(n, 1) >= 1 && of(n, 1) <= 53 ? Math.min(of(n, 1), 52) - 1 : null) }];
    case 'WNY':
      return [{ turn: 0, at: (n) => of(n, 2) * 53 + of(n, 1) }];
    default:
      return [];
  }
};

/** How well places that turn stand from the first to the last: 3 where each follows the one before, 0 where they do not. */
function fits(places: readonly number[], turn: number): number {
  const steps = places.slice(1).map((p, i) => (p - (places[i] ?? 0) + turn) % turn);
  if (steps.every((s) => s === 1)) return 3;
  if (steps.includes(0) || steps.reduce((a, b) => a + b, 0) >= turn) return 0;
  const turns = places.slice(1).flatMap((p, i) => (p < (places[i] ?? 0) ? [steps[i]] : []));
  return turns.every((s) => s === 1) ? 2 : 1;
}

/** Numbers that put the labels in their order, or null where they could stand either way. */
function ordered(places: readonly number[], turn: number): number[] | null {
  // Of two rows with one year, either may be the older one.
  if (turn === 0) return new Set(places).size === places.length ? [...places] : null;
  const [there, back] = [fits(places, turn), fits(places.toReversed(), turn)];
  if (there > back) return places.map((_, i) => i);
  return back > 0 && (there === 0 || back - there > 1) ? places.map((_, i) => -i) : null;
}

const CLOCK = /^(\d{1,2})(?::(\d\d))?\s?(am|pm|uhr|h)?$/;
function minutesOf(text: string): number | null {
  const [, hour, minute = '0', half] = CLOCK.exec(text.trim().toLowerCase()) ?? [];
  if (hour === undefined || Number(hour) > 24 || Number(minute) > 59) return null;
  const twelve = HALF.get(half ?? '');
  if (twelve === undefined)
    return text.includes(':') || half !== undefined ? Number(hour) * 60 + Number(minute) : null;
  return ((Number(hour) % 12) + twelve) * 60 + Number(minute);
}

const all = <T>(list: readonly (T | null)[]): T[] | null => {
  const found = list.filter((x) => x !== null);
  return found.length === list.length ? found : null;
};

/**
 * Where each label stands in time, as numbers to sort by. Null where they do not say, or where they fit two orders.
 * `along` is an axis: there "Run 1" and "Run 2", and bare numbers, stand in their order too.
 */
export function placesIn(labels: readonly string[], along: boolean): number[] | null {
  if (labels.length === 0) return [];
  const days = all(labels.map((l) => dayIn(l)));
  if (days !== null) return days.map(instant);
  const plain = labels.map((l) => l.replace(/\s*(\([^()]*\)|\*+)\s*$/, '').trim());
  if (along) {
    const clock = all(plain.map(minutesOf));
    if (clock !== null) return ordered(clock, 1440);
  }
  const read = all(plain.map(labelOf));
  const [first] = read ?? [];
  if (read !== null && first !== undefined && read.every((l) => l.form === first.form)) {
    // A bare "11.03" in a cell may be an amount.
    const ways = first.form === 'NN' && !along ? [] : readings(first.form);
    const found = ways.flatMap(({ turn, at }) => {
      const places = all(read.map((l) => at(l.n)));
      return places === null ? [] : [ordered(places, turn)];
    });
    const [one, ...others] = found.map((p) => (p === null ? null : ranks(p)));
    if (one !== undefined) return others.every((o) => String(o) === String(one)) ? one : null;
  }
  return along ? counted(plain) : null;
}

/** 0 for the first, 1 for the next: two readings that give the same order are one. */
function ranks(places: readonly number[]): number[] {
  const sorted = [...new Set(places)].sort((a, b) => a - b);
  return places.map((p) => sorted.indexOf(p));
}

/** The first letters of the days and of the months. */
const LETTERS = ['mtwtfss', 'smtwtfs', 'mdmdfss', 'jfmamjjasond'];
/** Where a count runs down to now: "3 days ago", "T-3". */
const DOWN = /(^|\P{L})(ago|vor|before|left|to go|bis|until)(\P{L}|$)|[-−–]\s?$/u;

/** "Run 1", "Run 2", "5 km": the same words around a number. */
function counted(labels: readonly string[]): number[] | null {
  if (LETTERS.includes(labels.join('').toLowerCase())) return labels.map((_, i) => i);
  const parts = all(labels.map((l) => /^(\D*)(\d{1,9}(?:\.\d{1,9})?)(\D*)$/.exec(l.toLowerCase())));
  const words = new Set(parts?.map((p) => `${p[1]}\n${p[3]}`));
  if (parts === null || words.size !== 1 || parts.some((p) => DOWN.test(p[1] ?? '') || DOWN.test(p[3] ?? '')))
    return null;
  const numbers = parts.map((p) => Number(p[2]));
  const up = numbers.every((n, i) => i === 0 || n > (numbers[i - 1] ?? 0));
  const down = numbers.every((n, i) => i === 0 || n < (numbers[i - 1] ?? 0));
  return up || down ? numbers : null;
}
