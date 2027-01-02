import type { Reader } from '../engine/rows.ts';
import type { Trigger } from './automation.ts';
import { oftenWords } from './cost-line.ts';
import { type CronMore, type Step, parseCron, wallAt } from './cron.ts';
import { zoneOf } from './missed.ts';
import { triggerOf } from './registries.ts';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  ...['January', 'February', 'March', 'April', 'May', 'June'],
  ...['July', 'August', 'September', 'October', 'November', 'December'],
];
const two = (n: number): string => String(n).padStart(2, '0');
const listed = (all: readonly string[]): string =>
  all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;

/** `Europe/Berlin` as people say it. */
export const placeOf = (zone: string): string => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');
/** `Friday, 25 December 2026 at 09:00, Berlin time`. */
export function timeWords(at: number, zone: string): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    ...{ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: zone },
  })
    .format(at)
    .replace(/^(\w+) /, '$1, ');
  const time = new Intl.DateTimeFormat('en-GB', {
    ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone },
  }).format(at);
  return `${day} at ${time}, ${placeOf(zone)} time`;
}

/** What a clock with fixed hours does, when that can be said plainly; else null. */
export function cronWords(expr: string, { nth, step }: CronMore = {}): string | null {
  const [, , day = '*', month = '*', weekday = '*'] = expr.trim().split(/\s+/);
  const c = parseCron(expr);
  if (c.kind !== 'fixed' || c.minutes.length * c.hours.length > 4) return null;
  const at = listed(c.hours.flatMap((h) => c.minutes.map((m) => `${two(h)}:${two(m)}`)));
  const weekdays = [...c.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = weekdays.map((d) => DAYS[d] ?? '');
  const days = [...c.days, ...c.atLatest].sort((a, b) => a - b);
  const months = [...c.months].sort((a, b) => a - b).map((m) => MONTHS[m - 1] ?? '');
  if (day !== '*' && (weekday !== '*' || nth !== undefined)) return null;

  if (month !== '*') {
    if (months.length > 4 || (step !== undefined && step.of !== 'year')) return null;
    const often = everyWords('year', step);
    if (nth !== undefined) return `${often} on the ${nthWords(nth, weekdays)} in ${listed(months)} at ${at}`;
    if (day === '*' || days.length !== 1) return null;
    return `${often} on ${listed(months.map((m) => `${days[0] ?? ''} ${m}`))} at ${at}`;
  }
  if (nth !== undefined || day !== '*') {
    if (step !== undefined && step.of !== 'month') return null;
    const which = nth === undefined ? listed(days.map(ordinal)) : nthWords(nth, weekdays);
    return `${everyWords('month', step)} on the ${which} at ${at}`;
  }
  if (weekday === '*') {
    if (step === undefined) return `every day at ${at}`;
    return step.of === 'day' ? `${everyWords('day', step)} at ${at}` : null;
  }
  const isWorkdays = weekdays.join() === '1,2,3,4,5';
  if (step === undefined) return isWorkdays ? `every weekday at ${at}` : `every ${listed(names)} at ${at}`;
  if (step.of !== 'week') return null;
  return `${everyWords('week', step)} ${isWorkdays ? 'from Monday to Friday' : `on ${listed(names)}`} at ${at}`;
}
const everyWords = (of: Step['of'], step: Step | undefined): string =>
  step === undefined ? `every ${of}` : `every ${step.n} ${of}s`;
const COUNTED = ['', 'first', 'second', 'third', 'fourth', 'fifth'];
/** `second Tuesday`, `last weekday`, `first and third Monday`. */
function nthWords(nth: readonly number[], weekdays: readonly number[]): string {
  const inOrder = nth.toSorted((a, b) => (a < 0 ? 99 + a : a) - (b < 0 ? 99 + b : b));
  const which = inOrder.map((n) =>
    n === -1 ? 'last' : n < 0 ? `${COUNTED[-n] ?? ordinal(-n)} last` : (COUNTED[n] ?? ordinal(n)),
  );
  const isWorkdays = weekdays.join() === '1,2,3,4,5';
  const names = weekdays.map((d) => DAYS[d] ?? '');
  const what =
    weekdays.length === 7
      ? 'day'
      : isWorkdays
        ? 'weekday'
        : names.length === 1
          ? names[0]
          : `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;
  return `${listed(which)} ${what}`;
}
/** `22 January 2027`, or `18 January 2027 to 24 January 2027`. */
export function dayWords(days: string): string {
  const [from = '', to = from] = days.split('/');
  const one = (d: string): string => {
    const { day, month, year } = Temporal.PlainDate.from(d);
    return `${day} ${MONTHS[month - 1] ?? ''} ${year}`;
  };
  return from === to ? one(from) : `${one(from)} to ${one(to)}`;
}
/** `20 January 2027`, or `20 January 2027 at 12:00`. */
const lastWords = (last: string): string => {
  const [day = '', time] = last.split('T');
  return time === undefined ? dayWords(day) : `${dayWords(day)} at ${time}`;
};
const ordinal = (n: number): string => {
  const ending = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${ending}`;
};

/** When it runs, for a sheet and a list row. */
export function whenWords(t: Trigger, owner: string, r?: Reader): string {
  if (t.kind === 'once')
    return `once, on ${timeWords(t.wall === undefined ? t.at : wallAt(t.wall, owner), owner)}`;
  if (t.kind !== 'cron') return triggerOf(t.kind).describe(t, { owner, ...(r === undefined ? {} : { r }) });
  const zone = zoneOf(t, owner);
  const where = t.tz === 'owner' ? 'where you are' : `${placeOf(zone)} time`;
  const often = cronWords(t.expr, t) ?? rawWords(t);
  const except = t.except === undefined ? '' : `, but not on ${listed(t.except.map(dayWords))}`;
  const until = t.last === undefined ? '' : `, until ${lastWords(t.last)}`;
  return `${often}, ${where}${until}${except}`;
}
/** What has no plain words is shown as it is written, with all that counts beside it. */
const rawWords = (t: Trigger & { kind: 'cron' }): string =>
  [
    `${oftenWords(t)} (${t.expr}`,
    ...(t.nth === undefined ? [] : [`of these in a month: ${t.nth.join(', ')}`]),
    ...(t.step === undefined ? [] : [`every ${t.step.n} ${t.step.of}s from ${t.step.from}`]),
  ].join('; ') + ')';
