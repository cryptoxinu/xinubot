import type { Tx } from '../store/index.ts';
import { type Reader, meta } from './rows.ts';
import { type Period, dayOf, monthOf, ownerZone } from './zone.ts';

const TRUSTED = 'trusted_time';
export type PeriodKind = 'day' | 'month';

export interface StoredPeriod extends Period {
  /** What came in between, so that nobody knows what was spent and counted in it. */
  unsure: Doubt | null;
}
/** The data was restored, or the clock was wrong and was set right. */
export type Doubt = 'restore' | 'clock';
const DOUBTS: readonly (Doubt | null)[] = [null, 'restore', 'clock'];

/** The latest time that was ever written down. Behind it, the clock was set back. */
export const trustedTime = (r: Reader): number => Number(meta(r, TRUSTED) ?? 0);
/** The time by which money and uses are counted. A clock that was set back stands still until it has caught up. */
export const countingTime = (r: Reader, now: number): number => Math.max(now, trustedTime(r));

/** A clock is off by less than this whenever it is set by the network. */
export const WRONG_MS = 60 * 60_000;
/** The clock shows a time that has been already: it was wrong then, or is now. What depends on the time waits (R-156). */
export const isSetBack = (r: Reader, now: number): boolean => now + WRONG_MS < trustedTime(r);
/**
 * The time that counts where the owner is there. Behind a wrong clock that is what the clock shows, so that a talk never
 * stops for a day that has not come.
 */
export const attendedTime = (r: Reader, now: number): number =>
  isSetBack(r, now) ? now : countingTime(r, now);
export const timeFor = (r: Reader, now: number, isAttended: boolean): number =>
  isAttended ? attendedTime(r, now) : countingTime(r, now);

const compute = (kind: PeriodKind, at: number, zone: string): Period =>
  kind === 'day' ? dayOf(at, zone) : monthOf(at, zone);

/**
 * The owner's day or month at that time, as it was fixed when it opened. One that is not written down yet begins where the
 * last one ended, and never takes the name of one that has been: a change of the time zone gives no day twice.
 */
export function periodAt(r: Reader, kind: PeriodKind, at: number): StoredPeriod {
  const there = r
    .prepare('SELECT name, opens, closes, unsure FROM periods WHERE kind = ? AND opens <= ? AND closes > ?')
    .get([kind, at, at]);
  if (there !== undefined)
    return {
      ...{ name: String(there['name']), from: Number(there['opens']), to: Number(there['closes']) },
      unsure: doubtOf(r, kind, at, Number(there['unsure'])),
    };
  const zone = ownerZone(r);
  const before = r
    .prepare('SELECT name, closes FROM periods WHERE kind = ? AND closes <= ? ORDER BY closes DESC LIMIT 1')
    .get([kind, at]);
  const local = compute(kind, at, zone);
  const isOver = before !== undefined && local.name <= String(before['name']);
  const next = isOver ? compute(kind, local.to, zone) : local;
  const ended = Number(before?.['closes'] ?? 0);
  const from = isOver ? ended : Math.max(next.from, ended);
  const after = r
    .prepare('SELECT min(opens) AS opens FROM periods WHERE kind = ? AND opens > ?')
    .get([kind, at])?.['opens'];
  const to = typeof after === 'number' ? Math.min(next.to, after) : next.to;
  return { name: next.name, from, to, unsure: null };
}
/** All that was spent stays known when only the clock was wrong, so the month is in doubt no longer than its day. */
function doubtOf(r: Reader, kind: PeriodKind, at: number, unsure: number): Doubt | null {
  const doubt = DOUBTS[unsure] ?? null;
  return kind === 'month' && doubt === 'clock' && periodAt(r, 'day', at).unsure === null ? null : doubt;
}

export interface Periods {
  at: number;
  day: StoredPeriod;
  month: StoredPeriod;
}
/**
 * The day and the month in which money counts now. Whoever lets a request out, says what is left or shows it asks here:
 * the calendar can be in another day already, after a change of the time zone.
 */
export function periodsNow(r: Reader, now: number, isAttended = true): Periods {
  const at = timeFor(r, now, isAttended);
  return { at, day: periodAt(r, 'day', at), month: periodAt(r, 'month', at) };
}
/** Since when both of them run. */
export const beganBoth = ({ day, month }: Omit<Periods, 'at'>): number => Math.max(day.from, month.from);

/** So many days up to the present one, the oldest first. Each ends where the next one begins, and no name comes twice. */
export function daysUpTo(r: Reader, now: number, count: number): Period[] {
  const days: Period[] = [];
  for (let at = periodsNow(r, now).at; days.length < count;) {
    const { name, from, to } = periodAt(r, 'day', at);
    const next = days[0];
    if (next === undefined) days.unshift({ name, from, to });
    else {
      const before = Temporal.PlainDate.from(next.name).subtract({ days: 1 }).toString();
      days.unshift({ name: name < next.name ? name : before, from, to: next.from });
    }
    at = from - 1;
  }
  return days;
}

/** Writes the time down, and the periods in which it lies. In every transaction that spends or counts something. */
export function openPeriods(t: Tx, now: number, isAttended = false): Periods {
  const at = timeFor(t, now, isAttended);
  if (at > trustedTime(t)) trust(t, at);
  const open = (kind: PeriodKind): StoredPeriod => {
    const p = periodAt(t, kind, at);
    t.prepare(
      `INSERT INTO periods (kind, name, opens, closes, unsure, created_at) VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT (kind, opens) DO NOTHING`,
    ).run([kind, p.name, p.from, p.to, at]);
    return p;
  };
  return { at, day: open('day'), month: open('month') };
}

/** After a restore: nobody knows what the periods of now have seen, so they count as used up until somebody says more. */
export function doubtPeriods(t: Tx, now: number): void {
  doubt(t, openPeriods(t, now).at, 'restore');
}
const doubt = (t: Tx, at: number, why: Doubt): void =>
  void t
    .prepare('UPDATE periods SET unsure = ? WHERE opens <= ? AND closes > ? AND unsure <> 1')
    .run([DOUBTS.indexOf(why), at, at]);
const trust = (t: Tx, at: number): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([TRUSTED, String(at), at]);
/** The month counts again, with what this database knows of it. The day does not, until it ends. */
export function trustMonth(t: Tx): void {
  t.prepare("UPDATE periods SET unsure = 0 WHERE unsure = 1 AND kind = 'month'").run([]);
}

/**
 * The owner has said on a device in their hand that the clock is right as it is now. Days that never came are taken back,
 * and what was written under their dates counts from this moment. What this day has seen stays in doubt.
 */
export function setClockRight(t: Tx, now: number): void {
  if (!isSetBack(t, now)) return;
  trust(t, now);
  t.prepare('DELETE FROM periods WHERE opens > ?').run([now]);
  const { day, month } = openPeriods(t, now);
  t.prepare(
    'UPDATE usage SET created_at = :now, period_day = :day, period_month = :month WHERE created_at > :now',
  ).run({ now, day: day.name, month: month.name });
  t.prepare('UPDATE reservations SET created_at = :now WHERE created_at > :now').run({ now });
  // A plan-leave turn reserved under a day that never came moves onto the day that counts now, the same way usage does,
  // so none linger on a date the correction took away (R-637 point 8).
  t.prepare('UPDATE plan_turns SET created_at = :now, day = :day WHERE created_at > :now').run({
    now,
    day: day.name,
  });
  t.prepare('UPDATE actions SET dispatched_at = :now WHERE dispatched_at > :now').run({ now });
  t.prepare('UPDATE devices SET last_owner_act_at = :now WHERE last_owner_act_at > :now').run({ now });
  doubt(t, now, 'clock');
}
