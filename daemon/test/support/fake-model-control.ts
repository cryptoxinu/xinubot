/**
 * Small fakes for the L04 ports the control layer reads, until L04 is merged: a model-control stub whose profile state
 * a test sets, an allow-list filter, a credit/price stub and a usage reader. None reaches the network or the store.
 */
import type {
  AllowedChain,
  ChainOrder,
  ContextPolicy,
  Credit,
  ModelControl,
  ModelHealth,
  Prices,
  ProfileState,
  UsageReader,
} from '../../src/model-control/contracts.ts';

export class FakeModelControl implements ModelControl {
  ordered: ChainOrder | null = null;
  #profiles: ProfileState[];
  #health: ModelHealth[];
  constructor(profiles: ProfileState[], health: ModelHealth[] = []) {
    this.#profiles = profiles;
    this.#health = health;
  }
  profiles(): ProfileState[] {
    return this.#profiles;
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

export const fakePrices = (credits: Credit[] = []): Prices => ({ credits: () => credits });

export const fakeUsage = (byProvider: Record<string, number>): UsageReader => ({
  costForProvider: (provider: string) => byProvider[provider] ?? 0,
});
