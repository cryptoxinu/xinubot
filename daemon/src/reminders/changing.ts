import type { Automation, TimeTrigger } from '../scheduler/automation.ts';
import { parseCron } from '../scheduler/cron.ts';
import { endsAt } from '../scheduler/missed.ts';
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
  | { do: 'skip'; span: { from: string; to: string } }
  | { do: 'pause'; until?: string }
  | { do: 'resume' }
  | { do: 'remove' };
export interface Now {
  now: number;
  zone: string;
}
const MINUTE = 60_000;
const HALF = DAY_MINUTES / 2;

const localOf = (at: number, zone: string): Temporal.PlainDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).toPlainDateTime();
const dayOf = (at: number, zone: string): string => localOf(at, zone).toPlainDate().toString();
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
  if ('skip' in change) return skipped(change.skip, m, isOnce, now);
  if ('pause' in change) {
    const { until } = change.pause;
    // One that comes once has nothing between now and then: it comes on that day.
    if (isOnce && until !== undefined) return moved(until, undefined, m, now);
    return { do: 'pause', ...(until === undefined ? {} : { until }) };
  }
  if ('resume' in change) return { do: 'resume' };
  // It is about a firing that did not come, which is no card and no next time.
  if ('anyway' in change) return null;
  if ('alarm' in change) return { do: 'edit', edit: { alarm: true } };
  if ('shiftMinutes' in change) return shifted(change.shiftMinutes, m, isOnce, now);
  if ('when' in change) {
    if ('place' in change.when) return null;
    if ('at' in change.when) return moved(change.when.at, bare, m, now);
    const { every, except } = change.when;
    const own = except === undefined ? {} : { except };
    return { do: 'edit', edit: { every, ...keptOf(m.a, every, now.zone), ...own } };
  }
  return ruled(change.rule, change.except ?? [], m, now.zone);
}
/** Its end and the days that it leaves out, for a change that gives it another rule. */
function keptOf(a: Automation, rule: string, zone: string): Pick<ReminderEdit, 'last' | 'except'> {
  const { trigger } = a;
  // One that is counted anew has nothing of the old count.
  const end = rule.includes('COUNT=') ? a.expiresAt : endsAt(a, zone);
  return {
    ...(end === undefined || rule.includes('UNTIL=') ? {} : { last: end - MINUTE }),
    ...(trigger.kind !== 'cron' || trigger.except === undefined ? {} : { except: trigger.except }),
  };
}

/** "Not today" on what has come ends this one time. Any other span is left out, or moves a single one that lies in it. */
function skipped(span: { from: string; to: string }, m: Meant, isOnce: boolean, now: Now): Act | null {
  const at = m.firing?.dueAt ?? m.reminder.nextAt;
  const day = at === null ? null : dayOf(at, now.zone);
  const isIn = day !== null && span.from <= day && day <= span.to;
  if (isOnce) return isIn ? { do: 'skip', span } : null;
  if (m.firing !== undefined && span.from === span.to && isIn) return { do: 'done', firingId: m.firing.id };
  return { do: 'skip', span };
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
    return retimed({ ...trigger, expr: `${next.minute} ${next.hour} ${days.join(' ')}` });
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
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

type Cron = TimeTrigger & { kind: 'cron' };
/** Its days left out, its count of weeks and its end stay as they are. */
const retimed = (trigger: Cron): Act => ({ do: 'edit', edit: { trigger } });
const isWeekday = (d: string): boolean => (BY_DAY as readonly string[]).includes(d);
const numbers = (days: readonly string[]): number[] =>
  days.map((d) => (BY_DAY.indexOf(d as (typeof BY_DAY)[number]) + 1) % 7);

/** "Only on weekdays", "not on Fridays", "every other week instead": another rule at the same hour. */
function ruled(
  rule: string,
  except: readonly string[],
  m: Meant & { a: Automation },
  zone: string,
): Act | null {
  const { trigger } = m.a;
  if (trigger.kind !== 'cron') return null;
  const days = except.filter((d) => !isWeekday(d));
  if (rule === '' && days.length === except.length)
    return days.length === 0 ? null : { do: 'edit', edit: { except: [...(trigger.except ?? []), ...days] } };
  const old = parseCron(trigger.expr);
  const [minute, hour, day, month] = trigger.expr.trim().split(/\s+/);
  if (old.kind !== 'fixed' || days.length > 0) return null;
  const weekly = /^FREQ=WEEKLY(?:;INTERVAL=(\d+))?(?:;BYDAY=([A-Z,]+))?$/.exec(rule);
  if (rule !== '' && (weekly === null || (weekly[1] !== undefined && weekly[2] !== undefined))) {
    // A whole rule. One that names no hour keeps the one it has.
    if (except.length > 0 || old.hours.length !== 1 || old.minutes.length !== 1) return null;
    const time = rule.includes('BYHOUR=')
      ? {}
      : { at: `${two(old.hours[0] ?? 0)}:${two(old.minutes[0] ?? 0)}` };
    const tz = trigger.tz === 'owner' ? {} : { tz: trigger.tz };
    return { do: 'edit', edit: { every: rule, ...time, ...tz, ...keptOf(m.a, rule, zone) } };
  }
  // Counted days of a month have no days of the week that could be fewer.
  if (day !== '*' || month !== '*' || trigger.nth !== undefined) return null;
  const [, interval, named] = weekly ?? [];
  if (interval !== undefined && named === undefined) {
    const first = m.firing?.dueAt ?? m.reminder.nextAt;
    if (first === null || old.weekdays.size === 7) return null;
    const from = dayOf(first, zone);
    return retimed({ ...trigger, step: { n: Number(interval), of: 'week', from } });
  }
  const left = (named === undefined ? [...old.weekdays] : numbers(named.split(',')))
    .filter((d) => !numbers(except).includes(d))
    .sort((x, y) => x - y);
  if (left.length === 0) return null;
  return retimed({ ...trigger, expr: `${minute} ${hour} * * ${left.join(',')}` });
}
const two = (n: number): string => String(n).padStart(2, '0');
