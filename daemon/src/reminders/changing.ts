import type { Automation } from '../scheduler/automation.ts';
import { parseCron } from '../scheduler/cron.ts';
import type { ReminderEdit } from '../scheduler/reminders.ts';
import { DAY_MINUTES } from './dayparts.ts';
import type { BareHour, ReminderChange } from './form.ts';
import { BY_DAY } from './pieces.ts';
import type { Meant } from './which.ts';

/** What is done with a reminder that is there. */
export type Act =
  | { do: 'edit'; edit: ReminderEdit }
  | { do: 'snooze'; until: string; firingId: string }
  | { do: 'done'; firingId?: string }
  | { do: 'remove' };
export interface Now {
  now: number;
  zone: string;
}
const MINUTE = 60_000;
const HALF = DAY_MINUTES / 2;

const localOf = (at: number, zone: string): Temporal.PlainDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).toPlainDateTime();
const wall = (d: Temporal.PlainDateTime): string => d.toString({ smallestUnit: 'minute' });
const isAhead = (d: Temporal.PlainDateTime, { now, zone }: Now): boolean =>
  d.toZonedDateTime(zone).epochMilliseconds > now;

/** What a change comes to for this reminder (R-496), or null when code cannot carry it out and a model reads the sentence. */
export function actOf(
  change: ReminderChange,
  bare: BareHour | undefined,
  m: Meant & { a: Automation },
  now: Now,
): Act | null {
  const isOnce = m.a.trigger.kind === 'once';
  const { firing } = m;
  // "Done" answers the reminder that has come. Of one that is still ahead only a single one can be over.
  if ('done' in change) {
    if (firing !== undefined) return { do: 'done', firingId: firing.id };
    return isOnce ? { do: 'done' } : null;
  }
  if ('end' in change) {
    if (change.end === 'all') return { do: 'remove' };
    return firing === undefined ? null : { do: 'done', firingId: firing.id };
  }
  if ('skip' in change) {
    if (firing === undefined || change.skip.from !== change.skip.to) return null;
    const day = localOf(firing.dueAt, now.zone).toPlainDate().toString();
    return day === change.skip.from ? { do: 'done', firingId: firing.id } : null;
  }
  if ('shiftMinutes' in change) return shifted(change.shiftMinutes, m, isOnce, now);
  if ('when' in change) return 'at' in change.when ? moved(change.when.at, bare, m, now) : null;
  if ('rule' in change) return ruled(change.rule, change.except ?? [], m.a);
  return null;
}

function shifted(minutes: number, m: Meant, isOnce: boolean, now: Now): Act | null {
  if (m.firing !== undefined) {
    // It has come, so it comes again so long from now.
    if (minutes <= 0) return null;
    const from = localOf(Math.ceil(now.now / MINUTE) * MINUTE, now.zone);
    return { do: 'snooze', until: wall(plus(from, minutes)), firingId: m.firing.id };
  }
  const { nextAt } = m.reminder;
  if (!isOnce || nextAt === null) return null;
  const at = plus(localOf(nextAt, now.zone), minutes);
  return isAhead(at, now) ? { do: 'edit', edit: { at: wall(at) } } : null;
}
/** Whole days keep the hour on the clock. */
const plus = (d: Temporal.PlainDateTime, minutes: number): Temporal.PlainDateTime =>
  d.add({ days: Math.trunc(minutes / DAY_MINUTES), minutes: minutes % DAY_MINUTES });

function moved(at: string, bare: BareHour | undefined, m: Meant & { a: Automation }, now: Now): Act | null {
  const [day = '', time = ''] = at.split('T');
  const { trigger } = m.a;
  if (trigger.kind === 'cron') {
    // Another day for something that repeats can mean one time or all of them.
    if (day !== '' || m.firing !== undefined) return null;
    const old = parseCron(trigger.expr);
    if (old.kind !== 'fixed' || old.hours.length !== 1 || old.minutes.length !== 1) return null;
    const [, , ...days] = trigger.expr.trim().split(/\s+/);
    const isPm = (old.hours[0] ?? 0) >= 12;
    const next = Temporal.PlainTime.from(bare === undefined ? time : inHalf(bare, isPm));
    return repeated(`${next.minute} ${next.hour} ${days.join(' ')}`, m.a, trigger);
  }
  const base = m.firing === undefined ? m.reminder.nextAt : now.now;
  if (base === null) return null;
  const old = localOf(base, now.zone);
  const date = day === '' ? old.toPlainDate() : Temporal.PlainDate.from(day);
  // A bare hour takes the half of the time that it replaces where that lies ahead (rule 65).
  const isPm = localOf(m.firing?.dueAt ?? base, now.zone).hour >= 12;
  const times =
    bare === undefined
      ? [time === '' ? old.toPlainTime() : Temporal.PlainTime.from(time)]
      : [isPm, !isPm].map((pm) => Temporal.PlainTime.from(inHalf(bare, pm)));
  const next = times.map((t) => date.toPlainDateTime(t)).find((d) => isAhead(d, now));
  if (next === undefined) return null;
  if (m.firing !== undefined) return { do: 'snooze', until: wall(next), firingId: m.firing.id };
  return { do: 'edit', edit: { at: wall(next) } };
}
function inHalf({ hour, minute }: BareHour, isPm: boolean): string {
  const minutes = (hour % 12) * 60 + minute + (isPm ? HALF : 0);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** Its end is kept as a moment and is asked for as a day, so one that has an end is left to a model. */
const repeated = (every: string, a: Automation, { tz }: { tz: string }): Act | null =>
  a.expiresAt === undefined ? { do: 'edit', edit: { every, ...(tz === 'owner' ? {} : { tz }) } } : null;

/** "Only on weekdays", "not on Fridays": other days of the week at the same hour. */
function ruled(rule: string, except: readonly string[], a: Automation): Act | null {
  const { trigger } = a;
  if (trigger.kind !== 'cron') return null;
  const old = parseCron(trigger.expr);
  const [minute, hour, day, month] = trigger.expr.trim().split(/\s+/);
  if (old.kind !== 'fixed' || day !== '*' || month !== '*') return null;
  const named = /^FREQ=WEEKLY;BYDAY=([A-Z,]+)$/.exec(rule)?.[1];
  const numbers = (days: readonly string[]): number[] =>
    days.map((d) => (BY_DAY.indexOf(d as (typeof BY_DAY)[number]) + 1) % 7);
  if (rule !== '' && named === undefined) return null;
  const left = (named === undefined ? [...old.weekdays] : numbers(named.split(',')))
    .filter((d) => !numbers(except).includes(d))
    .sort((x, y) => x - y);
  return left.length === 0 ? null : repeated(`${minute} ${hour} * * ${left.join(',')}`, a, trigger);
}
