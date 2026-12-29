import type { TextWorkOrder } from '@xinu/proto';
import type { StandingOnly } from '../../policy/types.ts';
import type { Automation } from '../../scheduler/automation.ts';
import { cronAfter, wallAt } from '../../scheduler/cron.ts';
import { zoneOf } from '../../scheduler/missed.ts';
import { whenWords } from '../../scheduler/words.ts';

type Limits = Pick<TextWorkOrder, 'timeZone' | 'perRun' | 'perDay' | 'total' | 'schedule'>;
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
  const horizon = local(now, timeZone).add({ days: 180 }).epochMilliseconds;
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
      : local(first, timeZone).startOfDay().add({ days: terms.days }).epochMilliseconds;
  if (end !== undefined && end > horizon) return null;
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
    timeZone,
    perRun,
    perDay: perRun * Math.max(...days.values()),
    schedule,
    ...(total === undefined ? {} : { total: perRun * total }),
  };
}
