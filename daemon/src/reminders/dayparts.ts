import type { JsonObject } from '@xinu/proto';
import { type BareHour, type DayPart, type DayParts, PARTS, type ReadAs } from './form.ts';
import { EN } from './words.ts';

export const DAY_MINUTES = 24 * 60;
/** Said when the hour of a part has gone: so long from now, so long before its window ends, and never sooner than that. */
const [AN_HOUR, BEFORE_END, SOONEST] = [60, 15, 5];

export const minutesOf = (time: string): number => {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
};
const two = (n: number): string => String(n).padStart(2, '0');
export const timeOf = (minutes: number): string => {
  const n = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${two(Math.floor(n / 60))}:${two(n % 60)}`;
};

/** The table of R-494, before the owner has changed anything. */
export const usualParts = (): DayParts => ({
  times: Object.fromEntries(PARTS.map((p) => [p, EN.parts[p].time])) as Record<DayPart, string>,
  ...{ dayAlone: {}, otherHalf: [], counts: {} },
});

/** The row of `owner_state` with the hours of the owner's day. */
export const DAYPARTS = 'dayparts';
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const isTime = (x: unknown): x is string => typeof x === 'string' && TIME.test(x);
const objectOf = (x: unknown): JsonObject =>
  typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as JsonObject) : {};

/** The hours in the value of that row. One that is missing, or is no time, is that of the table. */
export function partsOf(value: unknown): DayParts {
  const kept = objectOf(value);
  const usual = usualParts();
  const [times, alone] = [objectOf(kept['times']), objectOf(kept['dayAlone'])];
  const { otherHalf } = kept;
  return {
    times: Object.fromEntries(PARTS.map((p) => [p, isTime(times[p]) ? times[p] : usual.times[p]])) as Record<
      DayPart,
      string
    >,
    dayAlone: {
      ...(isTime(alone['work']) ? { work: alone['work'] } : {}),
      ...(isTime(alone['personal']) ? { personal: alone['personal'] } : {}),
    },
    otherHalf: Array.isArray(otherHalf) ? otherHalf.filter((h) => typeof h === 'number') : [],
    counts: objectOf(kept['counts']),
  };
}

/** The span in which a part is still running, in minutes of its day. It moves with the time of the part. */
export function windowOf(part: DayPart, parts: DayParts): { from: number; to: number } {
  const { time, from, to } = EN.parts[part];
  const by = minutesOf(parts.times[part]) - minutesOf(time);
  return { from: minutesOf(from) + by, to: minutesOf(to) + by };
}

/**
 * When a part of the day is, said with no day (rule 61), as minutes of the day on which it was said: beyond 1,440 it is the
 * next day. `seconds`: what the clock shows beyond the minute, for nothing comes sooner than five whole minutes.
 */
export function partFromNow(
  part: DayPart,
  parts: DayParts,
  now: { minutes: number; seconds: number },
): number {
  const time = minutesOf(parts.times[part]);
  // Also "tonight", said after midnight: it is the evening of the day that has begun.
  if (time > now.minutes) return time;
  const { to } = windowOf(part, parts);
  if (now.minutes > to) return time + DAY_MINUTES;
  const soonest = now.minutes + SOONEST + (now.seconds > 0 ? 1 : 0);
  return Math.max(soonest, Math.min(now.minutes + AN_HOUR, to - BEFORE_END));
}

/** Of a day with no hour (R-494, point 4). */
export const dayAloneTime = (parts: DayParts, space: string): string =>
  (space === 'work' ? parts.dayAlone.work : parts.dayAlone.personal) ?? parts.times.morning;

export const hour24 = (hour: number, half: 'am' | 'pm'): number => (hour % 12) + (half === 'pm' ? 12 : 0);

/** Undefined for a time that the owner named in full. */
export function readAsOf(o: {
  hasHour: boolean;
  part: DayPart | undefined;
  bare: BareHour | undefined;
}): ReadAs | undefined {
  if (!o.hasHour) return o.part === undefined ? 'day' : `part:${o.part}`;
  const { bare } = o;
  if (bare === undefined || (bare.why !== 'table' && bare.why !== 'habit')) return undefined;
  return `hour:${bare.hour}:${bare.took}`;
}

export interface BareAsked {
  hour: number;
  minute: number;
  /** A word of the morning or of the evening stands in the same sentence. */
  word: 'am' | 'pm' | null;
  /** `none`: no day was named. `other`: another day than today, or something that repeats. */
  day: 'none' | 'today' | 'other';
}
/** What an hour with no half of the day means, by the table of R-495, and how many days from now. Null: it has gone. */
export function readBare(
  { hour, minute, word, day }: BareAsked,
  otherHalf: readonly number[],
  now: number,
): { bare: BareHour; minutes: number } | null {
  const table = (): 'am' | 'pm' => (hour >= 7 && hour <= 11 ? 'am' : 'pm');
  // Twelve is noon. Midnight has a word of its own.
  const said = hour === 12 ? null : word;
  const isOther = hour !== 12 && otherHalf.includes(hour);
  const other = table() === 'am' ? 'pm' : 'am';
  const half = said ?? (isOther ? other : null);
  const why = said !== null ? 'word' : isOther ? 'habit' : 'table';
  const at = (h: 'am' | 'pm'): number => hour24(hour, h) * 60 + minute;
  const is = (took: 'am' | 'pm', minutes: number) => ({
    bare: { hour, minute, took, why } as BareHour,
    minutes,
  });
  if (day === 'other') return is(half ?? table(), at(half ?? table()));
  // Only the hours from 7 to 11 are taken as the next of the two that is still to come.
  const halves = half !== null ? [half] : table() === 'am' ? (['am', 'pm'] as const) : (['pm'] as const);
  const next = halves.find((h) => at(h) > now);
  if (next !== undefined) return is(next, at(next));
  if (day === 'today') return null;
  const first = halves[0];
  return first === undefined ? null : is(first, at(first) + DAY_MINUTES);
}
