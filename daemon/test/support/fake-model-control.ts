/**
 * Small fakes for the L04 ports the control layer reads, until L04 is merged: a model-control stub whose profile state,
 * per-profile models and concrete `choices()` expansion a test sets, an allow-list filter, and a usage reader. None
 * reaches the network or the store.
 */
import type {
  AllowedChain,
  Capability,
  Choice,
  ChainOrder,
  ContextPolicy,
  ModelControl,
  ModelHealth,
  ModelInfo,
  ModelRef,
  ProfileState,
  Skipped,
} from '../../src/models/types.ts';
import type { ProviderCost } from '../../src/model-control/usage-view.ts';

/** A profile-state literal with sensible defaults; `usable` follows `state` unless set. */
export function profileState(p: {
  provider: string;
  profile: string;
  state?: ProfileState['state'];
  usable?: boolean;
  until?: number;
  quota?: ProfileState['quota'];
  creditLeftMicro?: number;
  sharedCreditLeftMicro?: number;
}): ProfileState {
  const state = p.state ?? 'ok';
  return {
    provider: p.provider,
    profile: p.profile,
    kind: 'endpoint',
    state,
    usable: p.usable ?? state === 'ok',
    ...(p.until === undefined ? {} : { until: p.until }),
    ...(p.quota === undefined ? {} : { quota: p.quota }),
    ...(p.creditLeftMicro === undefined ? {} : { creditLeftMicro: p.creditLeftMicro }),
    ...(p.sharedCreditLeftMicro === undefined ? {} : { sharedCreditLeftMicro: p.sharedCreditLeftMicro }),
  };
}

export function modelInfo(provider: string, model: string, capabilities: Capability[] = []): ModelInfo {
  return {
    provider,
    model,
    contextTokens: 200_000,
    maxOutputTokens: 8_000,
    capabilities,
    priced: true,
    efforts: [],
  };
}

export class FakeModelControl implements ModelControl {
  ordered: ChainOrder | null = null;
  readonly #profiles: ProfileState[];
  readonly #health: ModelHealth[];
  readonly #models: Record<string, ModelInfo[]>;
  constructor(
    profiles: ProfileState[],
    o: { health?: ModelHealth[]; models?: Record<string, ModelInfo[]> } = {},
  ) {
    this.#profiles = profiles;
    this.#health = o.health ?? [];
    this.#models = o.models ?? {};
  }
  profiles(): ProfileState[] {
    return this.#profiles;
  }
  models(profile: string): ModelInfo[] {
    return this.#models[profile] ?? [];
  }
  runtimeOf(): null {
    return null;
  }
  /** Expand each unqualified ref to one `Choice` per profile of its provider, in profile order; keep qualified refs. */
  choices(chain: readonly ModelRef[], policy: ContextPolicy): Choice[] {
    void policy; // this fake expands by provider only; the real control uses the policy
    const out: Choice[] = [];
    for (const ref of chain) {
      if (ref.profile !== undefined) {
        out.push({ ref });
        continue;
      }
      const own = this.#profiles.filter((p) => p.provider === ref.provider);
      if (own.length === 0) {
        const skipped: Skipped = { ref, why: 'model', detail: 'no profile for this provider' };
        out.push({ ref, skipped });
        continue;
      }
      for (const p of own) out.push({ ref: { ...ref, profile: p.profile } });
    }
    return out;
  }
  health(): ModelHealth[] {
    return this.#health;
  }
  orderChain(fn: ChainOrder): void {
    this.ordered = fn;
  }
}

/** Allows only the named providers, ignoring the policy detail (enough for the resolver's unit tests). */
export const allowProviders =
  (allowed: string[]): AllowedChain =>
  (chain) =>
    chain.filter((ref) => allowed.includes(ref.provider));

/** Allows or refuses by the policy's data class, to prove the resolver runs the filter first. */
export const allowUnlessRestricted: AllowedChain = (chain, p: ContextPolicy) =>
  p.dataClass === 'restricted' ? [] : chain;

/** A settled-cost adapter whose per-provider total a test sets; the period is ignored. */
export const fakeUsage =
  (byProvider: Record<string, number>): ProviderCost =>
  (provider: string) =>
    byProvider[provider] ?? 0;

/** Normalize a `ChainOrder` return into `{refs, skipped}` for assertions. */
export function orderResult(
  r: readonly ModelRef[] | { refs: readonly ModelRef[]; skipped: readonly Skipped[] },
): { refs: readonly ModelRef[]; skipped: readonly Skipped[] } {
  return Array.isArray(r)
    ? { refs: r, skipped: [] }
    : (r as { refs: readonly ModelRef[]; skipped: readonly Skipped[] });
}
