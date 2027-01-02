import type { AccountGroup } from '../models/switch-policy.ts';
import type { ModelRef, ProfileState, QuotaCount } from '../models/types.ts';

/** Kept free of each limit, in percent, when the owner says no share of their own. */
export const HEADROOM_PCT = 10;
/** A difference below this is none, so that two sign-ins do not change places with every answer. */
const STEP_PCT = 10;

/** How much of its tightest limit a sign-in has left, in percent. Null: nobody knows. */
export function roomOf(p: ProfileState | undefined): number | null {
  if (p === undefined) return null;
  const share = (left: number | undefined, of: number | undefined): number[] =>
    left === undefined || of === undefined || of <= 0 ? [] : [Math.min(100, Math.max(0, (100 * left) / of))];
  const count = (c: QuotaCount | undefined): number[] => share(c?.left, c?.of);
  const known = [
    ...count(p.quota?.window),
    ...count(p.quota?.inputTokens),
    ...count(p.quota?.outputTokens),
    ...count(p.quota?.tokens),
    ...count(p.quota?.requests),
    ...share(p.creditLeftMicro, p.creditMicro),
    ...share(p.sharedCreditLeftMicro, p.sharedCreditMicro),
  ];
  return known.length === 0 ? null : Math.min(...known);
}

export interface Candidate {
  ref: ModelRef;
  /** A request would go there now. */
  usable: boolean;
  /** Nothing is wrong with it but that it draws on a limit that another one has reached. */
  barred?: boolean;
  room: number | null;
  /** The group whose accounts follow the owner's switching preference. */
  plan: AccountGroup | null;
}
/**
 * The one with the most room first; then those of which nobody knows; then those that have less than the share to keep
 * free; then those that cannot be used now, and last those that only the limit of another one bars: whoever goes down
 * the list has to meet the limit before what it bars. Within each the owner's order counts. Two plans of one vendor do not take
 * turns by their limits (R-148), so all but the first stand behind everything that can be used. Where the owner lets one
 * plan take over from another (`switches`), the first is the first of them that can be used.
 */
export function balancedOrder(
  all: readonly Candidate[],
  headroomPct = HEADROOM_PCT,
  switches = false,
): ModelRef[] {
  const rank = ({ usable, barred, room, plan }: Candidate, i: number): [number, number, number] => {
    if (!usable) return [barred === true ? 5 : 4, 0, i];
    const isBefore = (c: Candidate): boolean => c.plan === plan && (!switches || c.usable);
    if (plan !== null && all.findIndex(isBefore) < i) return [3, 0, i];
    if (room === null) return [1, 0, i];
    return room <= headroomPct ? [2, 0, i] : [0, -Math.floor(room / STEP_PCT), i];
  };
  return all
    .map((c, i) => ({ ref: c.ref, rank: rank(c, i) }))
    .sort(({ rank: a }, { rank: b }) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    .map(({ ref }) => ref);
}
