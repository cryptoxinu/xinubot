/**
 * Admission for a subscription turn (R-147, R-637). Before anything starts, and again on every new turn, the lane must
 * be *certain* the turn may run on the owner's plan login. This is a pure decision over a few facts; the engine (L05)
 * supplies them and acts on the result.
 *
 * Who may run at all is no longer the attendance of the turn but the owner's signed leave (R-637). An attended root turn
 * of the owner (`isOwnersTurn`) needs none and passes as it always did; every other turn — unattended, a child, a
 * hand-off, even below a message of the owner — needs a leave that covers it, which `PlanLeaves` decides (the `look`
 * result arrives here as `turn`). The reservation itself is held and marked by the engine around the prompt; admission
 * only gates on whether a leave covers.
 *
 * Exemption is the owner being present now, not the origin the run inherited: the caller passes `ownersTurn`, the one
 * `isOwnersTurn` the planner reads, so admission and the planner can never disagree. A queued report or result that an
 * owner message turned into their attended root turn is the owner's turn even though its immutable origin stays foreign;
 * it is exempt here, and is never refused for its inherited origin (R-637 point 12).
 *
 * The rules, in order, each with a refusal the caller can act on:
 *   1. leave         — a non-exempt turn needs a leave that covers it (`no_leave`, `foreign_origin`, `share_used`).
 *   2. right provider— the turn's chosen provider is the one this lane serves.
 *   3. space allows  — every contributing space permits that provider for this context (L04's policy filter, R-114).
 *   4. plan-only     — the login bills the plan, not an API key (no surprise key bill).
 *   5. overage off   — paid overage (usage credits) is turned off, so the plan cannot spend real dollars (R-637 point 12).
 *
 * The order and checks of R-584 (provider, space, billing, overage) do not change; the leave gate is added before them,
 * and nothing falls over to a paid key by itself. A billing status is read live, because overage can be turned on or a
 * login swapped between turns.
 */
import type { AllowedChain, ContextPolicy, ModelRef } from '../../models/types.ts';

/** What the login's billing currently looks like; read fresh each turn (it can change). */
export interface BillingStatus {
  /** The login draws from the plan, not from an API key. */
  planOnly: boolean;
  /** Paid overage / usage credits are turned on, so the plan can spend real dollars past the included allowance. */
  overageEnabled: boolean;
}

/** Whether a leave covers this turn, as `PlanLeaves.look` found it. `waits` is handled by the engine, not here. */
export type LeaveDecision = { ok: true } | { refused: 'no_leave' | 'foreign_origin' | 'share_used' };

export interface TurnFacts {
  /**
   * Whether this is the owner's own attended root turn, exactly as the engine's `isOwnersTurn` reads it (the owner is
   * present now, by the run's `source`). Such a turn needs no leave; everything else does, whatever origin it inherited.
   */
  ownersTurn: boolean;
  /** The provider the resolver chose for this turn. */
  provider: string;
  /** The chain for this turn, run through the space policy filter. */
  refs: ModelRef[];
  policy: ContextPolicy;
  /**
   * Whether a leave covers this turn. Undefined for an attended root owner turn, which needs none; otherwise the `look`
   * result the engine passes in.
   */
  turn?: LeaveDecision;
}

export interface AdmitDeps {
  /** The provider this lane serves (the subscription provider). */
  subscriptionProvider: string;
  allowed: AllowedChain;
  /** The billing of the turn's sign-in, read live (overage can be turned on or the login swapped between turns). */
  billing: (profile: string) => BillingStatus;
}

export type AdmitCode =
  | 'foreign_origin'
  | 'no_leave'
  | 'share_used'
  | 'wrong_provider'
  | 'space_forbids'
  | 'not_plan_only'
  | 'overage_on';

export type AdmitResult = { ok: true } | { ok: false; code: AdmitCode; reason: string };

/** The owner's own attended root turn needs no leave (R-637 point 1); every other turn does. */
export const needsLeave = (turn: Pick<TurnFacts, 'ownersTurn'>): boolean => !turn.ownersTurn;

export function admit(turn: TurnFacts, deps: AdmitDeps): AdmitResult {
  if (needsLeave(turn)) {
    const leave = turn.turn;
    if (leave === undefined || 'refused' in leave) {
      const code: AdmitCode = leave === undefined ? 'no_leave' : leave.refused;
      const reason =
        code === 'foreign_origin'
          ? 'only the owner’s own work runs on a plan by a leave'
          : code === 'share_used'
            ? 'the leave’s turns for the day are used up'
            : 'no signed leave covers this run';
      return { ok: false, code, reason };
    }
  }
  if (turn.provider !== deps.subscriptionProvider) {
    return {
      ok: false,
      code: 'wrong_provider',
      reason: `this lane serves ${deps.subscriptionProvider}, not ${turn.provider}`,
    };
  }
  // The session always runs the chosen model, turn.refs[0]. A LATER same-provider entry that survives the policy filter
  // must not admit the turn, or a context a space allows only to another sign-in or model of this provider would reach
  // the wrong account (EN-17). Filter the chosen model alone and admit only if it itself survives.
  const self = turn.refs[0];
  const allowed = self === undefined ? [] : deps.allowed([self], turn.policy);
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
  const billing = deps.billing(turn.refs[0]?.profile ?? turn.provider);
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
