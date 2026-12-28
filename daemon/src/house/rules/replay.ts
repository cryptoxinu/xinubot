import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Ability, Value } from '../model.ts';
import {
  type PresenceRow,
  isSomebodyHome,
  knownAt,
  meansOf,
  presenceSince,
  reportsBefore,
} from './presence.ts';
import { nextSun } from './sun.ts';
import type { HouseRule, Place, Press } from './types.ts';
import { type Armed, type News, abilityOf, crossed, holds, isSo, isStartedBy } from './when.ts';
import { WINDOW, isYes } from './types.ts';

const DAY = 86_400_000;
/** So many days a proposal is tried on. */
export const DAYS = 7;

/** One line of the log that says what a part became. */
export interface Change {
  id: number;
  at: number;
  part: string;
  ability: Ability;
  from: Value | null;
  to: Value;
}
/** What happened in the house in some days. */
export interface Past {
  /** Since when there is a log, or when the days begin, if that is later. Null: there is none. */
  from: number | null;
  now: number;
  changes: readonly Change[];
  presence: readonly PresenceRow[];
  /** What each phone had said when the days begin. */
  phones: ReadonlyMap<string, PresenceRow>;
  /** What each part is now, for one that has not changed in all this time. */
  current(part: string, ability: Ability): Value | undefined;
  place: Place | null;
  zone: string;
  /** Of a rule that the clock starts: its times. Undefined: something starts it that no log tells of. */
  times?: readonly number[];
}
export interface Replayed {
  /** So many days were looked at. 0: there is nothing to try it on. */
  looked: number;
  runs: number[];
}
const NOTHING: Replayed = { looked: 0, runs: [] };
const key = (part: string, ability: Ability): string => `${part}|${ability}`;

/** What a line of the log is for a rule, as the event was when it came. */
function newsOf(c: Change): News {
  const value = c.to;
  const press =
    c.ability === 'sensor' && typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value['press'] as Press | undefined)
      : undefined;
  return {
    ...{ part: c.part, ability: c.ability, before: c.from ?? undefined, value, cause: 'switch', at: c.at },
    ...{ row: c.id, ...(press === undefined ? {} : { press }) },
  };
}
function sunTimes(rule: HouseRule, { place, now }: Past, from: number): number[] {
  const { when } = rule;
  if (when === null || !('sun' in when) || place === null) return [];
  const times: number[] = [];
  for (let next = nextSun(when, place, from); next !== null && next.at <= now;) {
    times.push(next.at);
    next = nextSun(when, place, next.at);
  }
  return times;
}

/** When a rule would have run in these days, by its trigger and its conditions as they were at each moment (R-481). */
export function replay(rule: HouseRule, past: Past): Replayed {
  const { from, now, changes } = past;
  const { when, onlyIf = [] } = rule;
  const asksWho = (when !== null && 'presence' in when) || onlyIf.some((c) => 'home' in c);
  const hasNobody = asksWho && past.presence.length === 0 && past.phones.size === 0;
  if (from === null || hasNobody || (when === null && past.times === undefined)) return NOTHING;

  const values = new Map<string, Value | undefined>();
  for (const c of [...changes].reverse()) values.set(key(c.part, c.ability), c.from ?? undefined);
  const reports = new Map(past.phones);
  const phonesAt = (at: number) => knownAt(reports.values(), at);
  let armed: Armed | undefined;
  /** When it has been so for the time that the rule says. */
  let since: number | null = null;
  const runs: number[] = [];
  const run = (at: number, heard = at): void => {
    if (at < from || at > now) return;
    const isHome = asksWho ? isSomebodyHome(phonesAt(heard)) : null;
    const isFit = onlyIf.every((c) =>
      holds(c, {
        ...{ at: heard, place: past.place, zone: past.zone, isHome },
        valueOf: (part, ability) => {
          const k = key(part, ability);
          return values.has(k) ? values.get(k) : past.current(part, ability);
        },
      }),
    );
    if (isFit) runs.push(at);
  };
  const isLasting = when !== null && 'state' in when && when.for !== undefined;
  const lastsMs = isLasting ? (when.for ?? 0) * 1000 : 0;
  const ripens = (until: number): void => {
    if (since === null || since + lastsMs > until) return;
    run(since + lastsMs);
    since = null;
  };

  type Point = { at: number; do: () => void };
  const points: Point[] = [
    ...(past.times ?? sunTimes(rule, past, from)).map((at) => ({ at, do: () => run(at) })),
    ...past.presence.map((p) => ({
      at: p.receivedAt,
      do: () => {
        // As on the live route, age the other phones on receipt, but keep the time of the crossing.
        const means = meansOf(phonesAt(p.receivedAt), p.device, p.state);
        reports.set(p.device, p);
        if (p.receivedAt - p.at > (rule.window ?? WINDOW) * 1000) return;
        if (when !== null && 'presence' in when && means.includes(when.presence)) run(p.at, p.receivedAt);
      },
    })),
    ...changes.map((c) => ({
      at: c.at,
      do: () => {
        const n = newsOf(c);
        values.set(key(c.part, c.ability), c.to);
        if (when === null) return;
        if ('sensor' in when && !isYes(when.what)) {
          if (when.sensor !== c.part || abilityOf(when) !== c.ability) return;
          armed ??= n.before === undefined ? undefined : crossed(when, n.before, undefined);
          const next = crossed(when, c.to, armed);
          armed = { armed: next.armed };
          if (next.fires) run(c.at);
          return;
        }
        if (isLasting && when.state === c.part && when.ability === c.ability && !isSo(when, c.to))
          since = null;
        if (!isStartedBy(when, n)) return;
        if (isLasting) since = c.at;
        else run(c.at);
      },
    })),
  ];
  for (const p of points.sort((a, b) => a.at - b.at)) {
    ripens(p.at);
    p.do();
  }
  ripens(now);
  return { looked: Math.max(1, Math.min(DAYS, Math.ceil((now - from) / DAY))), runs };
}

const parsed = (v: unknown): Value | null => (typeof v === 'string' ? (JSON.parse(v) as Value | null) : null);
/** What the log holds of these days. An act counts once it was done, and what was only asked for does not. */
export function pastOf(
  r: Reader,
  o: { now: number; place: Place | null; times?: readonly number[]; days?: number },
): Past {
  const start = o.now - (o.days ?? DAYS) * DAY;
  const first = r.prepare('SELECT min(at) AS at FROM house_log').get([])?.['at'];
  const rows = r
    .prepare(
      `SELECT id, at, part_id, ability, value_from, value_to FROM house_log
       WHERE at >= ? AND result IN ('told', 'confirmed') ORDER BY at, id`,
    )
    .all([start]);
  const state = r.prepare('SELECT value FROM house_state WHERE part_id = ? AND ability = ?');
  return {
    from: typeof first === 'number' ? Math.max(first, start) : null,
    now: o.now,
    changes: rows.map((row) => ({
      ...{ id: Number(row['id']), at: Number(row['at']), part: String(row['part_id']) },
      ...{ ability: String(row['ability']) as Ability, from: parsed(row['value_from']) },
      to: parsed(row['value_to']),
    })),
    ...{ presence: presenceSince(r, start), phones: reportsBefore(r, start) },
    current: (part, ability) => parsed(state.get([part, ability])?.['value']) ?? undefined,
    ...{ place: o.place, zone: ownerZone(r) },
    ...(o.times === undefined ? {} : { times: o.times }),
  };
}

const times = (n: number): string => (n === 1 ? 'once' : `${n} times`);
const dayAndTime = (at: number, zone: string): string => {
  const t = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const day = t.toLocaleString('en-GB', { weekday: 'long' });
  return `${day} ${t.toPlainTime().toString({ smallestUnit: 'minute' })}`;
};
/** So many of its times are said. */
const SAID = 4;
export function replayWords({ looked, runs }: Replayed, zone: string): string {
  if (looked === 0) return 'I have nothing to test it on yet.';
  const span = looked >= DAYS ? 'last week' : looked === 1 ? 'in the last day' : `in the last ${looked} days`;
  if (runs.length === 0) return `This would not have run ${span}.`;
  const said = runs.slice(-SAID).map((at) => dayAndTime(at, zone));
  const which = runs.length > SAID ? ', the last of them ' : ': ';
  return `This would have run ${times(runs.length)} ${span}${which}${said.join(', ')}.`;
}
