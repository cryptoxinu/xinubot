import type { DateOrder } from './types.ts';

const DAY_MS = 86_400_000;
/** The day numbers of 1970 in the two systems. */
const [SINCE_1900, SINCE_1904] = [25_569, 24_107];
const LAST_YEAR = 9999;

export type Moment = { date: string } | { datetime: string };
const writtenIn = (m: Moment): string => ('date' in m ? m.date : m.datetime);
/** Whether the calendar has this day and the clock this time. `Date` counts February 29 on into March where it has none. */
export const isMoment = (m: Moment): boolean => dateText(writtenIn(m)) !== null;
/**
 * The same moment gives the same number, however it is written: with seconds or without, and midnight as a day alone.
 * No number for a moment that there is not, so that it equals none.
 */
export const instantOf = (m: Moment): number =>
  isMoment(m) ? Date.parse(`${'date' in m ? `${m.date}T00:00` : m.datetime.replace(' ', 'T')}Z`) : NaN;

const two = (n: number): string => String(n).padStart(2, '0');
function clockText(ms: number): string {
  const [s, rest] = [Math.floor(ms / 1000), ms % 1000];
  const text = `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  return rest === 0 ? text : `${text}.${String(rest).padStart(3, '0')}`;
}

/**
 * The day and time that a number stands for. The system of 1900 has a 29 February in that year, which there never was;
 * the days before it are therefore one further on. No zone: the number has none. Null when it is no day.
 */
export function momentOf(digits: string, from1904: boolean): Moment | null {
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 0 || n > 3_000_000) return null;
  // The digits are good to about a hundredth of a millisecond.
  const ms = Math.round(n * DAY_MS);
  const [day, time] = [Math.floor(ms / DAY_MS), ms % DAY_MS];
  if (!from1904 && day === 0) return null;
  const false29 = !from1904 && day === 60;
  const unix = from1904 ? day - SINCE_1904 : day - SINCE_1900 + (day < 60 ? 1 : 0);
  const made = new Date(unix * DAY_MS);
  if (Number.isNaN(made.getTime()) || made.getUTCFullYear() > LAST_YEAR) return null;
  const date = false29 ? '1900-02-29' : made.toISOString().slice(0, 10);
  return time === 0 ? { date } : { datetime: `${date}T${clockText(time)}` };
}

/** A day, with or without a time, as day and time to the millisecond: the one form in which two can be compared. */
export function fullMoment(moment: string): string {
  const [day = '', time = ''] = moment.split('T');
  return `${day}T${time}${'00:00:00.000'.slice(time.length)}`;
}

/** Whether there is such a day. */
function dayText(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || y < 1 || y > LAST_YEAR) return null;
  const at = new Date(0);
  at.setUTCFullYear(y, m - 1, d);
  return at.getUTCDate() === d && at.getUTCMonth() === m - 1
    ? `${String(y).padStart(4, '0')}-${two(m)}-${two(d)}`
    : null;
}

/** The names of the months, short and long: English, German, French, Spanish, Italian, Portuguese. */
const MONTHS = new Map(
  [
    'jan january januar janv janvier ene enero gen gennaio janeiro',
    'feb february februar févr février febrero febbraio fev fevereiro',
    'mar march mär mrz märz mars marzo março',
    'apr april avr avril abr abril aprile',
    'may mai mayo mag maggio maio',
    'jun june juni juin junio giu giugno junho',
    'jul july juli juil juillet julio lug luglio julho',
    'aug august août ago agosto',
    'sep sept september septembre septiembre set settembre setembro',
    'oct october okt oktober octobre octubre ott ottobre out outubro',
    'nov november novembre noviembre novembro',
    'dec december dez dezember déc décembre dic diciembre dicembre dezembro',
  ].flatMap((names, i) => names.split(' ').map((name) => [name, i + 1] as const)),
);
/** 1 to 12, or 0 for another word. */
export const monthOf = (word: string): number => MONTHS.get(word.toLowerCase().replace(/\.$/, '')) ?? 0;

const TIME = String.raw`(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?\s*([AaPp][Mm])?\s*(Z|UTC|[+-]\d{2}:?\d{2})?)?`;
const ISO = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})${TIME}$`);
const DIGITS = new RegExp(String.raw`^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})${TIME}$`);
const DAY_FIRST = new RegExp(
  String.raw`^(\d{1,2})\.?[ ./-]?(?:de )?(\p{L}+\.?)[ ,./-]*(?:de )?(\d{4}|'?\d{2})${TIME}$`,
  'u',
);
const MONTH_FIRST = new RegExp(
  String.raw`^(\p{L}+\.?)[ -](\d{1,2})(?:,? |-)(\d{4}|(?<=, )\d{2})${TIME}$`,
  'u',
);

/** What one text can mean as a date: the same in every order, or something else in each. */
export interface DateText {
  /** The day for each order in which there is one. */
  days: Partial<Record<DateOrder, string>>;
  /** Empty without a time. */
  time: string;
  /** The zone as written, else empty. It is never used to move the time. */
  zone: string;
  /** The year has two digits, so its century is a guess. */
  isShort?: true;
  /** Written with points between numbers, which nobody does with the month in front. */
  hasPoints?: true;
}

/** Null for a time that there is not. */
function timeOf(parts: readonly (string | undefined)[]): { time: string; zone: string } | null {
  const [h, min, s = '0', fraction = '', half, zone = ''] = parts;
  if (h === undefined) return { time: '', zone: '' };
  let hour = Number(h);
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 23 || Number(min) > 59 || Number(s) > 59) return null;
  const ms = Number(fraction.padEnd(3, '0').slice(0, 3));
  return {
    time: clockText(((hour * 60 + Number(min)) * 60 + Number(s)) * 1000 + ms),
    zone: zone === 'Z' ? 'UTC' : zone,
  };
}
/** The century of two digits: 00 to 68 is 20xx. The map names the years of a column, so that a wrong one is seen. */
function yearOf(text: string): number {
  const digits = text.replace("'", '');
  return Number(digits) + (digits.length > 2 ? 0 : Number(digits) < 69 ? 2000 : 1900);
}

/** Null for a text that is no date in any order. */
export function dateText(text: string): DateText | null {
  const t = text.trim();
  if (!/\d/.test(t)) return null;
  const guess = (year = ''): { isShort?: true } =>
    year.replace("'", '').length === 2 ? { isShort: true } : {};
  const same = (day: string | null, rest: string[], year?: string): DateText | null => {
    const time = timeOf(rest);
    return day === null || time === null
      ? null
      : { days: { dmy: day, mdy: day, ymd: day }, ...time, ...guess(year) };
  };
  const iso = ISO.exec(t);
  if (iso !== null) return same(dayText(Number(iso[1]), Number(iso[2]), Number(iso[3])), iso.slice(4));
  const named = DAY_FIRST.exec(t);
  if (named !== null)
    return same(
      dayText(yearOf(named[3] ?? ''), monthOf(named[2] ?? ''), Number(named[1])),
      named.slice(4),
      named[3],
    );
  const month = MONTH_FIRST.exec(t);
  if (month !== null)
    return same(
      dayText(yearOf(month[3] ?? ''), monthOf(month[1] ?? ''), Number(month[2])),
      month.slice(4),
      month[3],
    );
  const m = DIGITS.exec(t);
  const [, a = '', mark, b = '', c = ''] = m ?? [];
  if (m === null || a.length === 3 || c.length === 3 || (a.length > 2 && c.length > 2)) return null;
  const time = timeOf(m.slice(5));
  if (time === null) return null;
  const made: [DateOrder, string | null][] = [
    ['dmy', a.length > 2 || c.length < 2 ? null : dayText(yearOf(c), Number(b), Number(a))],
    ['mdy', a.length > 2 || c.length < 2 ? null : dayText(yearOf(c), Number(a), Number(b))],
    // Two digits in front are a year only where the column says so; a year of four digits stands for itself.
    [
      'ymd',
      c.length > 2 || (a.length < 4 && `${a}${b}${c}`.length < 6)
        ? null
        : dayText(yearOf(a), Number(b), Number(c)),
    ],
  ];
  const days = Object.fromEntries(made.filter(([, day]) => day !== null)) as DateText['days'];
  return Object.keys(days).length === 0
    ? null
    : {
        ...{ days, ...time },
        ...(a.length < 4 && c.length < 4 ? { isShort: true } : {}),
        ...(mark === '.' ? { hasPoints: true } : {}),
      };
}
