import type { Reader } from '../engine/rows.ts';
import type { Trigger } from './automation.ts';
import { oftenWords } from './cost-line.ts';
import { parseCron, wallAt } from './cron.ts';
import { zoneOf } from './missed.ts';
import { triggerOf } from './registries.ts';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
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
export function cronWords(expr: string): string | null {
  const [, , day = '*', month = '*', weekday = '*'] = expr.trim().split(/\s+/);
  const c = parseCron(expr);
  if (month !== '*' || c.kind !== 'fixed' || c.minutes.length * c.hours.length > 4) return null;
  const at = listed(c.hours.flatMap((h) => c.minutes.map((m) => `${two(h)}:${two(m)}`)));
  if (day === '*' && weekday === '*') return `every day at ${at}`;
  if (day === '*') {
    const days = [...c.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    if (days.join() === '1,2,3,4,5') return `every weekday at ${at}`;
    return `every ${listed(days.map((d) => DAYS[d] ?? ''))} at ${at}`;
  }
  if (weekday !== '*') return null;
  const days = [...c.days, ...c.atLatest].sort((a, b) => a - b);
  return `every month on the ${listed(days.map(ordinal))} at ${at}`;
}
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
  return `${cronWords(t.expr) ?? `${oftenWords(t)} (${t.expr})`}, ${where}`;
}
