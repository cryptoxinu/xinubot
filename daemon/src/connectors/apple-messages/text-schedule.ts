import type { TextWorkOrder } from '@xinu/proto';
import type { StandingOnly } from '../../policy/types.ts';
import type { Automation } from '../../scheduler/automation.ts';
import { cronAfter, wallAt } from '../../scheduler/cron.ts';
import { nextFiring, zoneOf } from '../../scheduler/missed.ts';
import { whenWords } from '../../scheduler/words.ts';

export const LIFETIME = 180 * 86_400_000;
type Limits = Pick<TextWorkOrder, 'expiresAt' | 'timeZone' | 'perRun' | 'perDay' | 'total' | 'schedule'>;
const local = (at: number, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);

/** Day one is the first firing in the zone on the original signature. */
export function orderedEnd(
  a: Pick<Automation, 'trigger' | 'expiresAt'>,
  days: number,
  timeZone: string,
  start: number,
): number {
  const sources = a.trigger.kind === 'group' ? a.trigger.any : [a.trigger];
  let first = Infinity;
  for (const source of sources) {
    if (source.kind !== 'cron' && source.kind !== 'once') return start;
    first = Math.min(first, nextFiring(source, timeZone, start)?.at ?? Infinity);
  }
  if (first === Infinity) return start;
  return Math.min(
    a.expiresAt ?? Infinity,
    local(first, timeZone).add({ days }).startOfDay().epochMilliseconds,
  );
}

/** Count actual scheduled times in the signed local day, including DST and overlapping triggers.
 * A plan too large to enumerate or with an unpredictable event needs different terms at setup. */
export function textLimits(
  a: Pick<Automation, 'trigger' | 'expiresAt'>,
  terms: NonNullable<StandingOnly['text']>,
  perRun: number,
  timeZone: string,
  now: number,
): Limits | null {
  const sources = a.trigger.kind === 'group' ? a.trigger.any : [a.trigger];
  const times = new Set<number>();
  const horizon = now + LIFETIME;
  const end = terms.days === undefined ? a.expiresAt : orderedEnd(a, terms.days, timeZone, now);
  const until = end ?? horizon;
  // Keep the single-window bound. Longer plans can span up to the routine's explicit run limit.
  const most = until > horizon ? 100_000 : 5000;
  const descriptions: string[] = [];
  for (const source of sources) {
    if (source.kind !== 'cron' && source.kind !== 'once') return null;
    descriptions.push(whenWords(source, timeZone));
    if (source.kind === 'once') {
      const at = source.wall === undefined ? source.at : wallAt(source.wall, timeZone);
      if (at > now && at < until) times.add(at);
    } else {
      let found = 0;
      for (const { at } of cronAfter(source.expr, zoneOf(source, timeZone), now, source)) {
        if (at >= until) break;
        times.add(at);
        if (times.size > most) return null;
        if (++found === terms.times) break;
      }
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  if (sorted[0] === undefined || sorted[0] >= horizon) return null;
  const days = new Map<string, number>();
  let count = 0;
  for (const at of sorted) {
    if (count === terms.times) break;
    const date = local(at, timeZone).toPlainDate().toString();
    days.set(date, (days.get(date) ?? 0) + 1);
    count++;
  }
  const runs = end !== undefined || sources.every((t) => t.kind === 'once') ? count : terms.times;
  const total = runs === undefined ? undefined : perRun * runs;
  if (total !== undefined && (until > horizon || (terms.times ?? 0) > count)) {
    descriptions.push(
      `Up to ${total} ${total === 1 ? 'text' : 'texts'} in all, including renewals. The end date shown is when this signature expires.`,
    );
  }
  const schedule = descriptions.join(' · ');
  if (schedule.length > 2048) return null;
  return {
    expiresAt: Math.min(until, horizon),
    timeZone,
    perRun,
    perDay: perRun * Math.max(...days.values()),
    schedule,
    ...(total === undefined ? {} : { total }),
  };
}
