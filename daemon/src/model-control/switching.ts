/**
 * The two switching modes (R-148, behaviour rules 3-5), each a `ChainOrder` that L04 runs once per request before its
 * attempt loop. Both read the live profile state from L04, so a reset counts from the next request without this lane
 * storing anything. Each exact target appears once; profiles that are cooling, out of quota, signed out or paused are
 * ordered last, so L04 reaches a healthy profile first and sends no request to the exhausted one (no second hop), and
 * returns to the first choice on its own once the bad one's reset time has passed (no flapping).
 *
 * The order never adds or removes providers against policy: L04 applies the policy filter on every attempt, after this.
 */
import type { ChainOrder, ModelRef, ProfileState } from './contracts.ts';
import { refLabel } from './labels.ts';

/** The profile a ref resolves to: its own, or the provider's first healthy one, else the provider's first. */
function stateFor(ref: ModelRef, profiles: ProfileState[]): ProfileState | undefined {
  const own = profiles.filter((p) => p.provider === ref.provider);
  if (ref.profile !== undefined) return own.find((p) => p.profile === ref.profile);
  return own.find((p) => p.state === 'ok') ?? own[0];
}

/** The exact target a ref names, so an identical (provider, profile, model) is not listed twice. */
const keyFor = (ref: ModelRef, st: ProfileState | undefined): string =>
  `${ref.provider}:${ref.profile ?? st?.profile ?? '*'}:${ref.model}`;

const isOk = (st: ProfileState | undefined): boolean => (st?.state ?? 'ok') === 'ok';

/** Dedupe the chain by exact target, keeping the first occurrence; returns refs with their resolved state. */
function dedupe(
  chain: ModelRef[],
  profiles: ProfileState[],
): { ref: ModelRef; st: ProfileState | undefined }[] {
  const seen = new Set<string>();
  const out: { ref: ModelRef; st: ProfileState | undefined }[] = [];
  for (const ref of chain) {
    const st = stateFor(ref, profiles);
    const key = keyFor(ref, st);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ref, st });
  }
  return out;
}

/** Fixed: keep the given order, but move every not-ok profile to the back so a healthy one is tried first. */
export function fixedOrder(profiles: () => ProfileState[]): ChainOrder {
  return (chain) => {
    const entries = dedupe(chain, profiles());
    const ok = entries.filter((e) => isOk(e.st)).map((e) => e.ref);
    const bad = entries.filter((e) => !isOk(e.st)).map((e) => e.ref);
    return [...ok, ...bad];
  };
}

export interface BalancedDeps {
  profiles: () => ProfileState[];
  /** Balanced moves a credit-limited profile to the back of the healthy group when it is within this percent. */
  headroomPct: number;
  /** The credit the owner loaded for a profile, from L04's `prices.credits()`; absent means no credit cap. */
  loadedMicro?: (provider: string, profile: string) => number | undefined;
}

/** Balanced: among healthy profiles, the one with the most room first; one within the credit headroom goes after. */
export function balancedOrder(deps: BalancedDeps): ChainOrder {
  const belowHeadroom = (st: ProfileState | undefined): boolean => {
    if (st?.creditLeftMicro === undefined) return false;
    const loaded = deps.loadedMicro?.(st.provider, st.profile);
    if (loaded === undefined || loaded <= 0) return false;
    return st.creditLeftMicro / loaded < deps.headroomPct / 100;
  };
  const room = (st: ProfileState | undefined): number =>
    st?.quota?.tokensLeft ?? st?.creditLeftMicro ?? Number.MAX_SAFE_INTEGER;
  return (chain) => {
    const entries = dedupe(chain, deps.profiles());
    const ok = entries.filter((e) => isOk(e.st));
    const bad = entries.filter((e) => !isOk(e.st));
    ok.sort((a, b) => {
      const ha = belowHeadroom(a.st);
      const hb = belowHeadroom(b.st);
      if (ha !== hb) return ha ? 1 : -1;
      return room(b.st) - room(a.st);
    });
    return [...ok.map((e) => e.ref), ...bad.map((e) => e.ref)];
  };
}

/** The one line a switch shows the owner (R-126); emitted where the loop picks a non-first entry. */
export const switchReason = (from: ModelRef, to: ModelRef, why: string): string =>
  `Switched from ${refLabel(from)} to ${refLabel(to)}: ${why}.`;
