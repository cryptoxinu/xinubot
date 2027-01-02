import type { JsonObject } from '@xinu/proto';
import { dayOf, dayStart, ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { keepPresenceSmall } from './rules/presence.ts';

/** The log keeps its rows for this long; then a day is one row of counts (R-471). */
const KEEP_ROWS_DAYS = 30;
/** Thirteen months. */
const KEEP_DAYS = 396;
const HOUR = 3_600_000;

interface Day {
  counts: Record<string, number>;
  /** Watts times milliseconds, and up to when it is counted. */
  meter: { sum: number; until: number; watts: number } | null;
  to: number;
}
const wattsOf = (json: unknown): number | null => {
  if (typeof json !== 'string') return null;
  // A meter that did not know told a null.
  const watts = (JSON.parse(json) as JsonObject | null)?.['watts'];
  return typeof watts === 'number' ? watts : null;
};

/** Makes one row of each day whose log is old: how often what changed, and the watt-hours that a meter told. */
export function keepHouseSmall(t: Tx, now: number): void {
  const zone = ownerZone(t);
  const before = dayStart(now, zone, -KEEP_ROWS_DAYS);
  const days = new Map<string, Day>();
  for (const l of t.prepare('SELECT * FROM house_log WHERE at < ? ORDER BY at, id').all([before])) {
    const [at, ability] = [Number(l['at']), String(l['ability'])];
    const { name, from, to } = dayOf(at, zone);
    const key = `${String(l['part_id'])} ${name}`;
    const day = days.get(key) ?? { counts: {}, meter: null, to };
    days.set(key, day);
    day.counts[ability] = (day.counts[ability] ?? 0) + 1;
    if (ability !== 'energy') continue;
    // A meter holds its last value until it tells another one; before the first of a day it is the one that it had.
    const was = day.meter ?? { sum: 0, until: from, watts: wattsOf(l['value_from']) ?? 0 };
    const sum = was.sum + was.watts * (at - was.until);
    day.meter = { sum, until: at, watts: wattsOf(l['value_to']) ?? 0 };
  }
  const put = t.prepare(
    `INSERT INTO house_days (part_id, day, counts, meter_sum, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (part_id, day) DO NOTHING`,
  );
  for (const [key, { counts, meter, to }] of days) {
    const sum = meter === null ? null : Math.round((meter.sum + meter.watts * (to - meter.until)) / HOUR);
    put.run([...key.split(' '), JSON.stringify(counts), sum, now]);
  }
  t.prepare('DELETE FROM house_log WHERE at < ?').run([before]);
  keepPresenceSmall(t, now);
  t.prepare('DELETE FROM house_days WHERE day < ?').run([dayOf(dayStart(now, zone, -KEEP_DAYS), zone).name]);
}
