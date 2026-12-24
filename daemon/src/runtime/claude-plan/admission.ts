/**
 * Admission for a subscription turn (R-147, L39-A4 and A7). Before anything starts, and again on every new turn, the
 * lane must be *certain* the turn may run on the owner's plan login. This is a pure decision over a few facts; the
 * engine (L05) supplies them and acts on the result.
 *
 * The rules, in order, each with a refusal the caller can act on:
 *   1. attended      — Xinu's own scheduled, unattended or child work never runs on a subscription login. This is a
 *                      conservative rule of Xinu taken for caution, not a claim about the vendor's terms (R-147).
 *   2. root turn     — a child (sub-agent) turn never runs on the subscription either; only a root owner turn.
 *   3. right provider— the turn's chosen provider is the one this lane serves.
 *   4. space allows  — every contributing space permits that provider for this context (L04's policy filter, R-114).
 *   5. plan-only     — the login bills the plan, not an API key (no surprise key bill).
 *   6. overage off   — paid overage (usage credits) is turned off, so the plan cannot spend real dollars (A7).
 *
 * The port shapes mirror L04 `models/types.ts` (`ContextPolicy`, `ModelRef`, `AllowedChain`) at `7828ead`; they are
 * stated here, not copied as code, and repoint when L04 lands. A billing status is read live, because overage can be
 * turned on or a login swapped between turns.
 */

/** L04 `ModelRef`: provider-qualified model, optional concrete profile. */
export interface ModelRef {
  provider: string;
  model: string;
  profile?: string;
}
/** L04 `ContextPolicy`: the spaces that contributed, the highest data class, and whether anything is private. */
export interface ContextPolicy {
  spaces: string[];
  dataClass: 'public' | 'personal' | 'work' | 'restricted';
  private: boolean;
}
/** L04 `AllowedChain` (R-114): the subset of a chain whose providers every contributing space allows for this context. */
export type AllowedChain = (chain: readonly ModelRef[], p: ContextPolicy) => readonly ModelRef[];

/** What the login's billing currently looks like; read fresh each turn (it can change). */
export interface BillingStatus {
  /** The login draws from the plan, not from an API key. */
  planOnly: boolean;
  /** Paid overage / usage credits are turned on, so the plan can spend real dollars past the included allowance. */
  overageEnabled: boolean;
}

export interface TurnFacts {
  attended: boolean;
  /** Null for a root owner turn; a string for a child (sub-agent) turn. */
  parentId: string | null;
  /** The provider the resolver chose for this turn. */
  provider: string;
  /** The chain for this turn, run through the space policy filter. */
  refs: readonly ModelRef[];
  policy: ContextPolicy;
}

export interface AdmitDeps {
  /** The provider this lane serves (the subscription provider). */
  subscriptionProvider: string;
  allowed: AllowedChain;
  billing: () => BillingStatus;
}

export type AdmitCode =
  'unattended' | 'child' | 'wrong_provider' | 'space_forbids' | 'not_plan_only' | 'overage_on';

export type AdmitResult = { ok: true } | { ok: false; code: AdmitCode; reason: string };

export function admit(turn: TurnFacts, deps: AdmitDeps): AdmitResult {
  if (!turn.attended) {
    return {
      ok: false,
      code: 'unattended',
      reason: 'a subscription turn runs only while the owner is present',
    };
  }
  if (turn.parentId !== null) {
    return { ok: false, code: 'child', reason: 'a child turn never runs on the owner subscription login' };
  }
  if (turn.provider !== deps.subscriptionProvider) {
    return {
      ok: false,
      code: 'wrong_provider',
      reason: `this lane serves ${deps.subscriptionProvider}, not ${turn.provider}`,
    };
  }
  const allowed = deps.allowed(turn.refs, turn.policy);
  if (!allowed.some((r) => r.provider === turn.provider)) {
    const what = `${turn.policy.dataClass}${turn.policy.private ? ', private,' : ''} data of ${
      turn.policy.spaces.join(', ') || 'no known space'
    }`;
    return {
      ok: false,
      code: 'space_forbids',
      reason: `a contributing space does not allow ${turn.provider} for ${what}`,
    };
  }
  const billing = deps.billing();
  if (!billing.planOnly) {
    return { ok: false, code: 'not_plan_only', reason: 'the login is not certain to bill the plan alone' };
  }
  if (billing.overageEnabled) {
    return {
      ok: false,
      code: 'overage_on',
      reason: 'paid overage is on, so the plan could spend real dollars',
    };
  }
  return { ok: true };
}
