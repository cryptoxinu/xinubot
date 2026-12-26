import type { JsonObject } from '@xinu/proto';
import { minutesOf, timeOf, windowOf } from './dayparts.ts';
import type { DayPart, DayParts } from './form.ts';

/** Three corrections alike, in a row, change what a word means (rule 64). */
const IN_A_ROW = 3;
const [ALIKE, ROUND] = [30, 15];

/** What was corrected and has not taught anything yet, the newest last. */
interface Counts {
  parts?: Partial<Record<DayPart, string[]>>;
  bare?: Record<string, number>;
  alone?: Record<string, string[]>;
}
export type Learned = { part: DayPart; time: string } | { hour: number } | { alone: string; time: string };
export interface Taught {
  parts: DayParts;
  /** Said once, in the line of the correction that taught it, with Undo. */
  learned?: Learned;
}

const countsOf = (parts: DayParts): Counts => parts.counts as Counts;
const withCounts = (parts: DayParts, counts: Counts): DayParts => ({
  ...parts,
  counts: counts as unknown as JsonObject,
});

/** The middle one of the last three when each is near the others, to a quarter of an hour. */
function agreed(times: readonly string[]): string | null {
  const last = times.slice(-IN_A_ROW).map(minutesOf);
  const [low, middle, high] = last.sort((a, b) => a - b);
  if (low === undefined || middle === undefined || high === undefined || high - low > ALIKE) return null;
  return timeOf(Math.round(middle / ROUND) * ROUND);
}
const added = (times: readonly string[] | undefined, time: string): string[] =>
  [...(times ?? []), time].slice(-IN_A_ROW);

/** A reminder that code made from a part of the day was moved to another time. Outside the window it teaches nothing. */
export function partMoved(parts: DayParts, part: DayPart, time: string): Taught {
  const { from, to } = windowOf(part, parts);
  const at = minutesOf(time);
  if (at < from || at > to) return { parts };
  const counts = countsOf(parts);
  const times = added(counts.parts?.[part], time);
  const found = agreed(times);
  const next = withCounts(parts, {
    ...counts,
    parts: { ...counts.parts, [part]: found === null ? times : [] },
  });
  if (found === null || found === parts.times[part]) return { parts: next };
  return { parts: { ...next, times: { ...parts.times, [part]: found } }, learned: { part, time: found } };
}

/** The one tap to the other half of a bare hour, or `false` when a later one was left as code had read it. */
export function bareTurned(parts: DayParts, hour: number, isTurned: boolean): Taught {
  const counts = countsOf(parts);
  const n = isTurned ? (counts.bare?.[hour] ?? 0) + 1 : 0;
  const isTaught = n >= IN_A_ROW;
  const next = withCounts(parts, { ...counts, bare: { ...counts.bare, [hour]: isTaught ? 0 : n } });
  if (!isTaught) return { parts: next };
  const { otherHalf } = parts;
  const others = otherHalf.includes(hour) ? otherHalf.filter((h) => h !== hour) : [...otherHalf, hour];
  return { parts: { ...next, otherHalf: others.sort((a, b) => a - b) }, learned: { hour } };
}

/** The time that a reminder for a day alone got from the owner (R-494, point 4), apart for work and the rest. */
export function dayTimed(parts: DayParts, space: string, time: string): Taught {
  const alone = space === 'work' ? 'work' : 'personal';
  const counts = countsOf(parts);
  const times = added(counts.alone?.[alone], time);
  const found = agreed(times);
  const next = withCounts(parts, { ...counts, alone: { ...counts.alone, [alone]: times } });
  if (found === null || found === parts.dayAlone[alone]) return { parts: next };
  return {
    parts: { ...next, dayAlone: { ...parts.dayAlone, [alone]: found } },
    learned: { alone, time: found },
  };
}
