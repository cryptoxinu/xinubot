/**
 * Per-turn spend for a subscription turn (L39-A7). The SDK reports `total_cost_usd` and `modelUsage` as the running
 * totals of the whole `query()` call, and `usage` per turn only. So the per-turn vendor *estimate* is the delta of the
 * cumulative total since the previous turn, never the raw total (which would over-report every turn after the first).
 *
 * The owner pays nothing to the plan for an included turn, so the *billed* cost is zero (L04 owner-zero pricing) and the
 * lane books exactly one `plan_turn` unit per turn; the vendor estimate is kept separate and never billed (R-117e). A
 * resume or a new query resets the cumulative baseline to a smaller number; when the cumulative drops, the baseline is
 * taken from zero again so one turn's delta is never negative or inflated by a stale baseline.
 */

export interface CumulativeUsage {
  /** The running total cost in USD across the whole `query()` call. */
  totalCostUsd: number;
}

export interface TurnBill {
  /** One plan turn, whatever its token count. */
  unit: 'plan_turn';
  count: 1;
  /** What the owner is billed for the plan: nothing for an included turn (owner-zero pricing). */
  costMicro: 0;
  /** The vendor's own estimate for this turn, in micro-dollars; kept for display, never billed. */
  estimatedMicro: number;
}

const toMicro = (usd: number): number => Math.round(usd * 1_000_000);

/** Tracks the cumulative total across a session so each turn books its own delta. One instance per session. */
export class TurnSpend {
  #prevTotalUsd = 0;

  /** The bill for the turn whose cumulative total is `c`. Resets the baseline when the cumulative total drops. */
  turn(c: CumulativeUsage): TurnBill {
    const base = c.totalCostUsd < this.#prevTotalUsd ? 0 : this.#prevTotalUsd;
    const deltaUsd = Math.max(0, c.totalCostUsd - base);
    this.#prevTotalUsd = c.totalCostUsd;
    return { unit: 'plan_turn', count: 1, costMicro: 0, estimatedMicro: toMicro(deltaUsd) };
  }
}
