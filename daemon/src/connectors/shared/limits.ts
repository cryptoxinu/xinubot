/** When each limit of a check stood last, by a key of its own. No word of anybody stands in it. */
export type Limits = Record<string, number>;

/** One that comes and goes within this time is one limit, and no news each time. */
const GONE_MS = 7 * 24 * 60 * 60_000;

/**
 * A check that finds nothing tells a limit of itself once. After that the limit stands beside real news alone, until it was
 * gone for a week. `before`: what the last check kept, and when that was. `standing`: the limits of this one.
 */
export function limitsNow(
  before: { at: number; limits?: Limits } | null,
  standing: readonly string[],
  now: number,
): { limits: Limits; isNew: boolean } {
  // Of a check that runs once a month, what stood the last time still stands.
  const known = Object.entries(before?.limits ?? {}).filter(
    ([, at]) => at === before?.at || at > now - GONE_MS,
  );
  const limits = Object.fromEntries([...known, ...standing.map((key) => [key, now] as const)]);
  return { limits, isNew: standing.some((key) => !known.some(([k]) => k === key)) };
}
