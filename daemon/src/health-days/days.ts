import type {
  HealthDay,
  HealthDaysReport,
  HealthKind,
  HealthReading,
  HealthState,
  OwnDay,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { dayIn } from '../memory/dates.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { firstDay, kindsNow, plus, stale, stateOf, tell } from './kinds.ts';

export const KEPT_DAYS = 400;

/** A day with the time at which the phone read it, which may lie before its end. */
export interface ReadDay extends HealthDay {
  readAt: number;
}
/** The night of a day is over at six in the evening, as the phone counts it. */
const NIGHT_ENDS = '18:00';

/** Whether it was read after its end. Else the number is only what there was at that hour. */
export function isWhole({ kind, day, readAt }: ReadDay, zone: string): boolean {
  const date = Temporal.PlainDate.from(day);
  const end =
    kind === 'sleep'
      ? date.toZonedDateTime({ timeZone: zone, plainTime: NIGHT_ENDS })
      : date.add({ days: 1 }).toZonedDateTime(zone);
  return readAt >= end.epochMilliseconds;
}

/** The unit of each, and the most that a day can have. What lies above it was not read of one day. */
const OF_A_DAY: Readonly<Record<HealthKind, { unit: string; most: number }>> = {
  steps: { unit: 'count', most: 200_000 },
  sleep: { unit: 'minutes', most: 1_440 },
  pulse: { unit: 'bpm', most: 250 },
  training: { unit: 'minutes', most: 1_500 },
};

const isDay = (day: string): boolean => {
  try {
    return Temporal.PlainDate.from(day, { overflow: 'reject' }).toString() === day;
  } catch {
    return false;
  }
};
function todayIn(zone: string, at: number): OwnDay {
  try {
    return dayIn(at, zone);
  } catch {
    throw new XinuError('invalid_argument', 'no such time zone');
  }
}

/** Takes what the phone read. The same days sent twice count once, and a later look replaces an earlier one. */
export function takeDays(t: Tx, report: HealthDaysReport, o: { deviceId: string; now: number }): HealthState {
  const state = stateOf(t);
  if (state.kinds.length === 0 || report.revision !== state.revision) throw stale();
  const today = todayIn(report.zone, o.now);
  const [oldest, first] = [plus(today, -KEPT_DAYS), state.first ?? ''];
  const isTaken = ({ kind, day, value }: HealthReading): boolean =>
    state.kinds.includes(kind) &&
    isDay(day) &&
    day <= today &&
    day > oldest &&
    day >= first &&
    (value ?? 0) <= OF_A_DAY[kind].most;
  // A clock that is ahead must not keep its word above every later one.
  const readAt = Math.min(report.readAt, o.now);
  const write = t.prepare(
    `INSERT INTO health_days (kind, day, value, unit, read_at, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (kind, day) DO UPDATE SET value = excluded.value, read_at = excluded.read_at,
       device_id = excluded.device_id WHERE excluded.read_at >= read_at`,
  );
  const before = t.prepare('SELECT value FROM health_days WHERE kind = ? AND day = ?');
  const valueOf = (kind: HealthKind, day: OwnDay) => before.get([kind, day])?.['value'] ?? null;
  let isChanged = false;
  for (const { kind, day, value } of report.days.filter(isTaken)) {
    const old = valueOf(kind, day);
    // Zero is no value: Health says nothing by it.
    write.run([kind, day, value || null, OF_A_DAY[kind].unit, readAt, o.deviceId, o.now]);
    isChanged ||= valueOf(kind, day) !== old;
  }
  t.prepare('DELETE FROM health_days WHERE day <= ?').run([oldest]);
  return isChanged ? tell(t) : state;
}

/** The days of what is allowed now, from the oldest on. While it is off there are none. */
export function daysIn(
  r: Pick<SqlDriver, 'prepare'>,
  q: { kinds?: readonly HealthKind[]; from: OwnDay; to: OwnDay },
): ReadDay[] {
  const kinds = kindsNow(r).filter((k) => q.kinds?.includes(k) ?? true);
  const first = firstDay(r) ?? q.from;
  return r
    .prepare(
      `SELECT kind, day, value, read_at FROM health_days WHERE value IS NOT NULL AND day >= ? AND day <= ?
         AND kind IN (SELECT value FROM json_each(?)) ORDER BY kind, day`,
    )
    .all([first > q.from ? first : q.from, q.to, JSON.stringify(kinds)])
    .map((x) => ({
      ...{ kind: x['kind'] as HealthKind, day: String(x['day']), value: Number(x['value']) },
      readAt: Number(x['read_at']),
    }));
}
