/** When each limit of a check stood last, and when it was told last, by a key of its own. No word of anybody stands in it. */
export type Limits = Record<string, { at: number; told: number }>;

const DAY_MS = 24 * 60 * 60_000;
const WEEK_MS = 7 * DAY_MS;
/** A check that runs each morning does not run at the same second, and the hour of a zone may change. */
const AGAIN_MS = WEEK_MS - DAY_MS / 2;

/**
 * A check that finds nothing tells a limit of itself once. After that the limit stands beside real news alone, until it was
 * gone for a week. `before`: what the last check kept, and when that was. `standing`: the limits of this one. `weekly`: of
 * them those that the owner can end, as an account that cannot be read. They are told again once a week while they stand.
 * `isTold`: there is real news, so all that stands is told with it.
 */
export function limitsNow(
  before: { at: number; limits?: Limits } | null,
  standing: readonly string[],
  now: number,
  { weekly = [], isTold = false }: { weekly?: readonly string[]; isTold?: boolean } = {},
): { limits: Limits; isNew: boolean } {
  // Of a check that runs once a month, what stood the last time still stands.
  const known = new Map(
    Object.entries(before?.limits ?? {}).filter(([, x]) => x.at === before?.at || x.at > now - WEEK_MS),
  );
  const isNews = (key: string): boolean => {
    const last = known.get(key);
    return last === undefined || (weekly.includes(key) && now - last.told >= AGAIN_MS);
  };
  const isNew = standing.some(isNews);
  // One card tells all that stands.
  const told = (key: string): number => (isNew || isTold ? now : (known.get(key)?.told ?? now));
  const limits = Object.fromEntries([
    ...known,
    ...standing.map((key) => [key, { at: now, told: told(key) }] as const),
  ]);
  return { limits, isNew };
}
