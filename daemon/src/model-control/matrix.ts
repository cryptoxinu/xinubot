/**
 * The per-vendor switch matrix (R-148, behaviour rule 6). It decides, for one hop between two of the owner's own
 * sign-ins, whether the hop may happen automatically, needs a one-tap confirmation, or is `not_allowed`. The terms
 * were read on 2026-12-23 and are recorded in R-148 and the L39/L40 briefs. This is policy, not a model id, so it is
 * stated here, not read from a vendor.
 *
 * The decision turns on *why* the current profile is being left (`SwitchReason`), because a reached usage limit and a
 * service outage are different things:
 * - A **limit** is never a reason to move to another sign-in of the same vendor, nor to another profile that shares
 *   the same allowance (two API keys of one organisation are not extra capacity). Anthropic's AUP and OpenAI's SIWC
 *   terms both forbid rotating accounts to get around usage limits, and an owner tap cannot override that. The owner
 *   is instead offered a wait with the reset time or the next allowed entry of the chain (another vendor, or an
 *   owner-approved API profile with its own budget).
 * - An **outage** (the vendor is down) is ordinary availability failover. It is kept apart from limit avoidance: a
 *   hop to a different allowance is automatic; a hop to another of the owner's subscription accounts of the same
 *   vendor is at most a confirmed one-tap, never silent.
 *
 * Choosing which account a bot uses is a *setting* the owner makes in Models, applied at the next turn; it never comes
 * through this function and no limit card points to it.
 */
export type ProfileKind =
  | 'api_key'
  | 'claude_plan'
  | 'openai_siwc'
  | 'ambient'
  | 'gemini_api'
  | 'antigravity';

export interface SwitchEnd {
  provider: string;
  kind: ProfileKind;
  /**
   * Profiles that draw on one usage allowance share this id (e.g. two API keys of one organisation). Two profiles of
   * one allowance are never extra capacity for each other at a limit.
   */
  limitGroup?: string;
}

/** Why the current profile is being left. */
export type SwitchReason = 'limit' | 'unavailable';

export type SwitchPolicy = 'automatic' | 'one_tap' | 'not_allowed';
export interface SwitchDecision {
  policy: SwitchPolicy;
  /** The plain line the owner sees; always set for `one_tap` and `not_allowed`. */
  reason?: string;
}

/** A consumer subscription login, where the vendor's terms forbid rotating accounts to bypass limits. */
const isSubscription = (k: ProfileKind): boolean => k === 'claude_plan' || k === 'openai_siwc';

export function switchPolicy(from: SwitchEnd, to: SwitchEnd, why: SwitchReason): SwitchDecision {
  const sameVendorSubscription =
    from.provider === to.provider && isSubscription(from.kind) && isSubscription(to.kind);
  const sameAllowance = from.limitGroup !== undefined && from.limitGroup === to.limitGroup;

  if (why === 'limit') {
    if (sameVendorSubscription) {
      return {
        policy: 'not_allowed',
        reason:
          'a reached limit is not a reason to switch to another sign-in of the same vendor; wait for the reset or take the next allowed entry of the chain',
      };
    }
    if (sameAllowance) {
      return {
        policy: 'not_allowed',
        reason: 'these sign-ins share one usage allowance, so one is not extra capacity at a limit',
      };
    }
  }

  // Antigravity tokens must stay inside its own runtime (its terms exclude third-party token use), so never silent.
  if (from.kind === 'antigravity' || to.kind === 'antigravity') {
    return { policy: 'one_tap', reason: 'Antigravity runs only in its own harness; confirm the change' };
  }

  // Reaching here with a same-vendor subscription hop means the reason is an outage, not a limit: a confirmed one-tap,
  // never silent account rotation (OpenAI SIWC 3.1; the Anthropic AUP).
  if (sameVendorSubscription) {
    return {
      policy: 'one_tap',
      reason: "the vendor's terms do not allow silent account rotation; confirm the account change",
    };
  }

  return { policy: 'automatic' };
}
