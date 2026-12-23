/**
 * The usage view per profile (behaviour rule 10). It shows what is left and when it resets (from L04's live profile
 * state, which already carries the personal and the shared credit balances) and the cost today and this month per
 * provider (from L03's usage readers).
 *
 * Per-profile cost is deliberately "not available": the `usage` table (L03) records provider and model but no profile,
 * so cost cannot be split by profile without a schema change. That is change request L40-CR-1 against L04/L03; this
 * view states the gap rather than guessing. Personal and shared balances are shown separately, since a shared balance
 * is not a separate allowance per profile (L40-A3).
 */
import type { ModelControl, Period, ProfileState, QuotaSeen, UsageReader } from './contracts.ts';

export interface ProfileUsage {
  provider: string;
  profile: string;
  state: ProfileState['state'];
  until?: number;
  quota?: QuotaSeen;
  /** The credit left for this profile alone. */
  creditLeftMicro?: number;
  /** The credit left for the provider as a whole, shared by its profiles; not extra capacity per profile. */
  sharedCreditLeftMicro?: number;
  providerCostTodayMicro: number;
  providerCostMonthMicro: number;
  /** Not derivable from the ledger until `usage.profile` exists (L40-CR-1). */
  perProfileCost: 'not_available';
}

export function usageView(deps: {
  control: Pick<ModelControl, 'profiles'>;
  usage: UsageReader;
  today: Period;
  month: Period;
}): ProfileUsage[] {
  const todayByProvider = new Map<string, number>();
  const monthByProvider = new Map<string, number>();
  const cost = (provider: string, period: Period, cache: Map<string, number>): number => {
    const seen = cache.get(provider);
    if (seen !== undefined) return seen;
    const n = deps.usage.costForProvider(provider, period);
    cache.set(provider, n);
    return n;
  };

  return deps.control.profiles().map((p): ProfileUsage => ({
    provider: p.provider,
    profile: p.profile,
    state: p.state,
    ...(p.until === undefined ? {} : { until: p.until }),
    ...(p.quota === undefined ? {} : { quota: p.quota }),
    ...(p.creditLeftMicro === undefined ? {} : { creditLeftMicro: p.creditLeftMicro }),
    ...(p.sharedCreditLeftMicro === undefined ? {} : { sharedCreditLeftMicro: p.sharedCreditLeftMicro }),
    providerCostTodayMicro: cost(p.provider, deps.today, todayByProvider),
    providerCostMonthMicro: cost(p.provider, deps.month, monthByProvider),
    perProfileCost: 'not_available',
  }));
}
