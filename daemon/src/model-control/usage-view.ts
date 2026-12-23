/**
 * The usage view per profile (behaviour rule 10). It shows what is left and when it resets (from L04's live profile
 * state and the owner's loaded credit) and the cost today and this month per provider (from L03's usage readers).
 *
 * Per-profile cost is deliberately "not available": the `usage` table (L03) records provider and model but no profile,
 * so cost cannot be split by profile without a schema change. That is change request L40-CR-1 against L04/L03; this
 * view states the gap rather than guessing.
 */
import type { ModelControl, Period, Prices, ProfileState, QuotaSeen, UsageReader } from './contracts.ts';

export interface ProfileUsage {
  provider: string;
  profile: string;
  state: ProfileState['state'];
  until?: number;
  quota?: QuotaSeen;
  creditLeftMicro?: number;
  providerCostTodayMicro: number;
  providerCostMonthMicro: number;
  /** Not derivable from the ledger until `usage.profile` exists (L40-CR-1). */
  perProfileCost: 'not_available';
}

export function usageView(deps: {
  control: ModelControl;
  prices: Prices;
  usage: UsageReader;
  today: Period;
  month: Period;
}): ProfileUsage[] {
  const credits = deps.prices.credits();
  const todayByProvider = new Map<string, number>();
  const monthByProvider = new Map<string, number>();
  const cost = (provider: string, period: Period, cache: Map<string, number>): number => {
    const seen = cache.get(provider);
    if (seen !== undefined) return seen;
    const n = deps.usage.costForProvider(provider, period);
    cache.set(provider, n);
    return n;
  };

  return deps.control.profiles().map((p): ProfileUsage => {
    const credit = credits.find(
      (c) => c.provider === p.provider && (c.profile === p.profile || c.profile === null),
    );
    const creditLeftMicro = p.creditLeftMicro ?? credit?.leftMicro;
    return {
      provider: p.provider,
      profile: p.profile,
      state: p.state,
      ...(p.until === undefined ? {} : { until: p.until }),
      ...(p.quota === undefined ? {} : { quota: p.quota }),
      ...(creditLeftMicro === undefined ? {} : { creditLeftMicro }),
      providerCostTodayMicro: cost(p.provider, deps.today, todayByProvider),
      providerCostMonthMicro: cost(p.provider, deps.month, monthByProvider),
      perProfileCost: 'not_available',
    };
  });
}
