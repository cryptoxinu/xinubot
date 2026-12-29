import type { TextWorkOrder } from '@xinu/proto';
import type { StandingOnly } from '../../policy/types.ts';
import type { Automation } from '../../scheduler/automation.ts';
import { cronAfter, wallAt } from '../../scheduler/cron.ts';
import { zoneOf } from '../../scheduler/missed.ts';
import { whenWords } from '../../scheduler/words.ts';

export const LIFETIME = 180 * 86_400_000;
type Limits = Pick<TextWorkOrder, 'expiresAt' | 'timeZone' | 'perRun' | 'perDay' | 'total' | 'schedule'>;
const local = (at: number, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);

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
  const until = Math.min(horizon, a.expiresAt ?? horizon);
  const descriptions: string[] = [];
  for (const source of sources) {
    if (source.kind !== 'cron' && source.kind !== 'once') return null;
    descriptions.push(whenWords(source, timeZone));
    if (source.kind === 'once') {
      const at = source.wall === undefined ? source.at : wallAt(source.wall, timeZone);
      if (at > now && at < until) times.add(at);
    } else {
      for (const { at } of cronAfter(source.expr, zoneOf(source, timeZone), now, source)) {
        if (at >= until) break;
        times.add(at);
        if (times.size > 5000) return null;
      }
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  const first = sorted[0];
  if (first === undefined) return null;
  const days = new Map<string, number>();
  const end =
    terms.days === undefined
      ? undefined
      : local(first, timeZone).add({ days: terms.days }).startOfDay().epochMilliseconds;
  if (end !== undefined && Math.min(end, a.expiresAt ?? Infinity) > horizon) return null;
  let count = 0;
  for (const at of sorted) {
    if (at >= (end ?? Infinity) || count === terms.times) break;
    const date = local(at, timeZone).toPlainDate().toString();
    days.set(date, (days.get(date) ?? 0) + 1);
    count++;
  }
  const total =
    terms.times ??
    (end !== undefined || (a.expiresAt ?? Infinity) <= horizon || sources.every((t) => t.kind === 'once')
      ? count
      : undefined);
  const schedule = descriptions.join(' · ');
  if (schedule.length > 2048) return null;
  return {
    expiresAt: Math.min(until, end ?? Infinity),
    timeZone,
    perRun,
    perDay: perRun * Math.max(...days.values()),
    schedule,
    ...(total === undefined ? {} : { total: perRun * total }),
  };
}
