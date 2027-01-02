import type { Tx } from '../store/index.ts';

/** The owner's time zone: that of the phone last used, else the host's. One in question waits for the answer (R-541). */
export function ownerZone(r: Pick<Tx, 'prepare'>): string {
  const row = r
    .prepare(
      `SELECT time_zone FROM devices WHERE kind = 'phone' AND state = 'enrolled' AND is_owners = 1
         AND time_zone IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1`,
    )
    .get();
  const zone = row === undefined ? hostZone() : String(row['time_zone']);
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
    return zone;
  } catch {
    return hostZone();
  }
}
const hostZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

const local = (at: number, zone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);

/** A time as a clock reading in a given zone, e.g. `2026-12-23 14:05 Europe/Vienna` — what the owner reads, not UTC. */
export function localWhen(at: number, zone: string): string {
  const t = local(at, zone);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${t.toPlainDate().toString()} ${two(t.hour)}:${two(t.minute)} ${zone}`;
}

/** The hour and the minute that a clock in that zone shows, e.g. `14:05`. */
export const clockTime = (at: number, zone: string): string =>
  local(at, zone).toPlainTime().toString({ smallestUnit: 'minute' });

/** "Monday". */
export const dayName = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: zone }).format(at);

export interface Period {
  /** `2027-01-15` or `2027-01`. */
  name: string;
  from: number;
  to: number;
}
/** The calendar day at that time. One with a change of the clocks is still one day. */
export function dayOf(at: number, zone: string): Period {
  const start = local(at, zone).startOfDay();
  return {
    name: start.toPlainDate().toString(),
    from: start.epochMilliseconds,
    to: start.add({ days: 1 }).startOfDay().epochMilliseconds,
  };
}
export function monthOf(at: number, zone: string): Period {
  const start = local(at, zone).with({ day: 1 }).startOfDay();
  return {
    name: start.toPlainDate().toPlainYearMonth().toString(),
    from: start.epochMilliseconds,
    to: start.add({ months: 1 }).startOfDay().epochMilliseconds,
  };
}
/** The start of the day that lies `days` away. */
export const dayStart = (at: number, zone: string, days: number): number =>
  local(at, zone).startOfDay().add({ days }).startOfDay().epochMilliseconds;

/** The first time after `at` when a clock in that zone shows this, on this day of the week (1 is Monday) if one is given. */
export function nextLocal(at: number, zone: string, hour: number, minute: number, weekday?: number): number {
  const now = local(at, zone);
  for (let days = 0; ; days++) {
    const day = now.toPlainDate().add({ days });
    if (weekday !== undefined && day.dayOfWeek !== weekday) continue;
    // A time that the clocks skip is moved on by as much as they are.
    const due = day.toZonedDateTime({ timeZone: zone, plainTime: { hour, minute } }).epochMilliseconds;
    if (due > at) return due;
  }
}
