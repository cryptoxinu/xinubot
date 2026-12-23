/**
 * The two switching modes (R-148, behaviour rules 3-5), each a `ChainOrder` that L04 runs once per request before its
 * attempt loop. Both read L04's live profile state and its concrete `choices()` expansion, so a reset counts from the
 * next request without this lane storing anything.
 *
 * Both expand the chain to **concrete profiles first** (L04 `choices()`), before any ordering or de-duplication
 * (L40-A5): an entry without a profile stands for each of its provider's, in order, so an unqualified ref can never
 * deduplicate away a qualified sibling or guess a profile. A profile that is not usable now (cooling, quota, signed
 * out, paused) or that `choices()` already passed over (policy, unsupported, retired) is moved to `skipped` with its
 * reason, so L04 sends it no request (no second hop) and returns to the first choice on its own once a reset passes
 * (no flapping). The policy filter still runs after this, on every attempt.
 */
import type {
  Choice,
  ChainOrder,
  ContextPolicy,
  ModelRef,
  ProfileState,
  Skipped,
} from './contracts.ts';
import { refLabel } from './labels.ts';

export interface SwitchDeps {
  profiles: () => ProfileState[];
  /** L04's concrete expansion of the chain, with any entries it already passes over (policy, unsupported, retired). */
  choices: (chain: readonly ModelRef[], policy: ContextPolicy) => Choice[];
}

const keyFor = (ref: ModelRef): string => `${ref.provider}:${ref.profile ?? '*'}:${ref.model}`;

const stateFor = (ref: ModelRef, profiles: ProfileState[]): ProfileState | undefined =>
  ref.profile === undefined
    ? undefined
    : profiles.find((p) => p.provider === ref.provider && p.profile === ref.profile);

/** Why a not-usable profile is passed over, from its state. */
const whyFor = (st: ProfileState): Skipped['why'] =>
  st.state === 'sign_in_lost'
    ? 'auth'
    : st.state === 'quota'
      ? 'quota'
      : st.state === 'paused'
        ? 'paused'
        : 'cooling';

interface Sorted {
  usable: { ref: ModelRef; st: ProfileState | undefined }[];
  skipped: Skipped[];
}

/**
 * Expand to concrete profiles (keeping `choices()`' own skips), de-duplicate by exact target, and split into the
 * profiles a request may go to now and those it may not, with a reason for each of the latter.
 */
function split(
  chain: readonly ModelRef[],
  policy: ContextPolicy,
  deps: SwitchDeps,
): Sorted {
  const profiles = deps.profiles();
  const seen = new Set<string>();
  const usable: Sorted['usable'] = [];
  const skipped: Skipped[] = [];
  for (const choice of deps.choices(chain, policy)) {
    const key = keyFor(choice.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    if (choice.skipped !== undefined) {
      skipped.push(choice.skipped);
      continue;
    }
    const st = stateFor(choice.ref, profiles);
    if (st !== undefined && !st.usable) {
      skipped.push({
        ref: choice.ref,
        why: whyFor(st),
        detail: `${choice.ref.profile ?? ''} is ${st.state}`,
        ...(st.until === undefined ? {} : { until: st.until }),
      });
      continue;
    }
    usable.push({ ref: choice.ref, st });
  }
  return { usable, skipped };
}

/** Fixed: keep the given order; only not-usable profiles are dropped to `skipped` (stay, move only on failure). */
export function fixedOrder(deps: SwitchDeps): ChainOrder {
  return (chain, req) => {
    const { usable, skipped } = split(chain, req.policy, deps);
    return { refs: usable.map((u) => u.ref), skipped };
  };
}

export interface BalancedDeps extends SwitchDeps {
  /**
   * The smallest difference in comparable room that counts as "more": within it two profiles keep their input order,
   * so a tiny change between snapshots does not swing the leader back and forth (L40-A6). Fraction of the larger value.
   */
  tieBand?: number;
  /** A profile whose known room is at or below this floor is moved before a limit, to the back of the usable group. */
  floorMicro?: number;
  floorTokens?: number;
}

/** A profile's room in a single comparable unit, or `undefined` when the provider reports nothing (unknown stays unknown). */
function room(st: ProfileState | undefined): { unit: 'tokens' | 'micro'; value: number } | undefined {
  if (st === undefined) return undefined;
  if (st.quota?.tokensLeft !== undefined) return { unit: 'tokens', value: st.quota.tokensLeft };
  // Shared credit caps the personal balance: the effective room is the smaller of the two.
  const personal = st.creditLeftMicro;
  const shared = st.sharedCreditLeftMicro;
  const micro =
    personal !== undefined && shared !== undefined
      ? Math.min(personal, shared)
      : (personal ?? shared);
  if (micro !== undefined) return { unit: 'micro', value: micro };
  return undefined;
}

/**
 * Balanced: among the profiles a request may go to, the one with the most room first. Only comparable measurements are
 * ranked (same unit); an unknown room keeps its place rather than counting as the most capacity (L40-A6); a difference
 * within the tie band keeps the input order so the leader does not oscillate; a profile at or below the configured
 * floor is moved before a limit, to the back of the usable group.
 */
export function balancedOrder(deps: BalancedDeps): ChainOrder {
  const band = deps.tieBand ?? 0.1;
  const atFloor = (r: ReturnType<typeof room>): boolean => {
    if (r === undefined) return false;
    if (r.unit === 'tokens') return deps.floorTokens !== undefined && r.value <= deps.floorTokens;
    return deps.floorMicro !== undefined && r.value <= deps.floorMicro;
  };
  return (chain, req) => {
    const { usable, skipped } = split(chain, req.policy, deps);
    const withRoom = usable.map((u, i) => ({ ...u, i, room: room(u.st), floored: false }));
    for (const e of withRoom) e.floored = atFloor(e.room);
    const stable = [...withRoom].sort((a, b) => {
      // Floored profiles go last among the usable (move before a limit), keeping input order among themselves.
      if (a.floored !== b.floored) return a.floored ? 1 : -1;
      const ra = a.room;
      const rb = b.room;
      // Unknown or cross-unit: incomparable, keep input order.
      if (ra === undefined || rb === undefined || ra.unit !== rb.unit) return a.i - b.i;
      const larger = Math.max(ra.value, rb.value, 1);
      if (Math.abs(ra.value - rb.value) / larger < band) return a.i - b.i;
      return rb.value - ra.value;
    });
    return { refs: stable.map((e) => e.ref), skipped };
  };
}

/** The one line a switch shows the owner (R-126); emitted where the loop picks a non-first entry. */
export const switchReason = (from: ModelRef, to: ModelRef, why: string): string =>
  `Switched from ${refLabel(from)} to ${refLabel(to)}: ${why}.`;
