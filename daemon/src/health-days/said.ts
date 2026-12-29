import type { HealthKind, OwnDay } from '@xinu/proto';
import { clockTime } from '../engine/zone.ts';
import { type ReadDay, isWhole } from './days.ts';
import { plus } from './kinds.ts';

const NAMES: Readonly<Record<HealthKind, string>> = {
  steps: 'Steps',
  sleep: 'Sleep',
  pulse: 'Resting pulse',
  training: 'Training',
};
const COMPARED_DAYS = 7;

const count = new Intl.NumberFormat('en-US');
function amount(kind: HealthKind, value: number): string {
  if (kind === 'steps') return count.format(value);
  if (kind === 'pulse') return `${value} beats a minute`;
  const [hours, minutes] = [Math.floor(value / 60), value % 60];
  return [
    ...(hours > 0 ? [`${hours} h`] : []),
    ...(minutes > 0 || hours === 0 ? [`${minutes} min`] : []),
  ].join(' ');
}
const DATE = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
/** The sleep of a day is that of the night before its morning, so today's is not "so far": that night is over. */
function dayWords(kind: HealthKind, day: OwnDay, today: OwnDay): string {
  if (day === today) return kind === 'sleep' ? 'last night' : 'today';
  if (day === plus(today, -1)) return 'yesterday';
  return `on ${DATE.format(new Date(`${day}T00:00:00Z`))}`;
}

/**
 * One sentence about one number: the last day that has it, and the average of the seven days before. A day that was read
 * before its end is told with the hour, and is in no average. No advice, ever.
 */
export function saidOf(
  kind: HealthKind,
  days: readonly ReadDay[],
  { today, zone }: { today: OwnDay; zone: string },
): string {
  const mine = days.filter((d) => d.kind === kind);
  const last = mine.at(-1);
  if (last === undefined) return `${NAMES[kind]}: nothing came from Health.`;
  const since = plus(last.day, -COMPARED_DAYS);
  const before = mine
    .filter((d) => d.day >= since && d.day < last.day && isWhole(d, zone))
    .map((d) => d.value);
  const soFar = last.day === today && kind !== 'sleep' ? ' so far' : '';
  const hour = isWhole(last, zone) ? '' : `${soFar}, as of ${clockTime(last.readAt, zone)}`;
  const said = `${NAMES[kind]}: ${amount(kind, last.value)} ${dayWords(kind, last.day, today)}${hour}`;
  if (before.length === 0) return `${said}.`;
  const average = Math.round(before.reduce((a, b) => a + b, 0) / before.length);
  const of = before.length === COMPARED_DAYS ? 'the 7 days before' : `${before.length} of the 7 days before`;
  return `${said}. The average of ${of} is ${amount(kind, average)}.`;
}
