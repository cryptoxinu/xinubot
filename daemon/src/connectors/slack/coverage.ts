import { type Coverage, type GapWhy, type Range, atOf, compareTs, newestOf, tsAt } from './types.ts';

// Which times of a conversation were read without a hole. What was seen last and what was covered are two things: only a
// range that was read to its end is covered, and everything else stays a gap until it is read or too old.

const DAY = 24 * 60 * 60_000;
/** So long a hole is tried again, and so long the start of a thread is looked at for new replies. */
export const LONGEST_MS = 14 * DAY;
export const FIRST_MS = DAY;

/** `untilTs` null: up to the newest message that stands there. */
export interface Window {
  afterTs: string;
  untilTs: string | null;
}
export interface Outcome {
  window: Window;
  covered: Range | null;
  /** What was not read in this window, and why. */
  gaps: (Range & { why: GapWhy })[];
}

/** Up to where a conversation was looked at, read or not. */
const lastOf = ({ covered, gaps }: Coverage): string | null =>
  [...covered, ...gaps]
    .map((r) => r.untilTs)
    .reduce<string | null>((a, b) => (a === null ? b : newestOf(a, b)), null);

/** What a digest has to read: the holes that can still be closed, and everything after the last look. */
export function windowsOf(known: Coverage | undefined, first: string, now: number): Window[] {
  const oldest = tsAt(now - LONGEST_MS);
  const holes = (known?.gaps ?? []).flatMap((g): Window[] =>
    g.why === 'old_thread' || compareTs(g.untilTs, oldest) <= 0
      ? []
      : [{ afterTs: newestOf(g.afterTs, oldest), untilTs: g.untilTs }],
  );
  const last = known === undefined ? null : lastOf(known);
  return [...holes, { afterTs: newestOf(last ?? first, oldest), untilTs: null }];
}
/** The same conversation after these windows were read. */
export function after(known: Coverage | undefined, done: readonly Outcome[], now: number): Coverage {
  const oldest = tsAt(now - LONGEST_MS);
  const covered = joined([...(known?.covered ?? []), ...done.flatMap((d) => d.covered ?? [])]).filter(
    (r, n, all) => n === all.length - 1 || compareTs(r.untilTs, oldest) > 0,
  );
  const gaps = done.flatMap((d) => d.gaps).filter((g) => compareTs(g.untilTs, oldest) > 0);
  return { covered, gaps };
}
/** What was read and could not be told after all is a hole again, so that the next look reads it. */
export function untold({ covered, gaps }: Coverage, read: readonly Range[]): Coverage {
  const without = (r: Range, hole: Range): Range[] =>
    [
      { afterTs: r.afterTs, untilTs: compareTs(hole.afterTs, r.untilTs) < 0 ? hole.afterTs : r.untilTs },
      { afterTs: newestOf(hole.untilTs, r.afterTs), untilTs: r.untilTs },
    ].filter((x) => compareTs(x.afterTs, x.untilTs) < 0);
  return {
    covered: read.reduce<Range[]>((all, hole) => joined(all.flatMap((r) => without(r, hole))), covered),
    gaps: [...gaps, ...read.map((r) => ({ ...r, why: 'limit' as const }))],
  };
}
function joined(all: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const r of all.toSorted((a, b) => compareTs(a.afterTs, b.afterTs))) {
    const last = out.at(-1);
    if (last !== undefined && compareTs(r.afterTs, last.untilTs) <= 0)
      out[out.length - 1] = { afterTs: last.afterTs, untilTs: newestOf(last.untilTs, r.untilTs) };
    else out.push({ ...r });
  }
  return out;
}
export const isIn = (ts: string, { afterTs, untilTs }: Range): boolean =>
  compareTs(ts, afterTs) > 0 && compareTs(ts, untilTs) <= 0;
export const timesOf = (r: Range): { from: number; to: number } => ({
  from: atOf(r.afterTs),
  to: atOf(r.untilTs),
});
