import type { ProfileState } from './types.ts';

/** Whether one of the owner's own sign-ins may follow another in the middle of a request (R-148). */
export type SwitchPolicy = 'automatic' | 'one_tap' | 'not_allowed';
/** Why the one before is left. A limit that is reached and a vendor that is out are different things. */
export type SwitchReason = 'limit' | 'unavailable';
export interface SwitchDecision {
  policy: SwitchPolicy;
  /** A line for the owner, unless it is automatic. */
  reason?: string;
}
export type SwitchEnd = Pick<ProfileState, 'provider' | 'kind' | 'runtime'> & { allowance?: string | null };

/**
 * Whether two sign-ins draw on one limit. Where the owner did not name the limits of both, those of one provider do: two
 * keys of one organisation are no more room than one.
 */
export const sharesAllowance = (
  a: Pick<SwitchEnd, 'provider' | 'allowance'>,
  b: Pick<SwitchEnd, 'provider' | 'allowance'>,
): boolean =>
  a.allowance == null || b.allowance == null ? a.provider === b.provider : a.allowance === b.allowance;

/**
 * A limit is never gone around: neither with another plan of the same vendor, as the terms of the vendors forbid it
 * whatever the owner says, nor with a sign-in that draws on the same limit. An outage is no limit, so another key may
 * take over; from one plan to another the owner is asked. Which sign-in is used first is a setting, and no hop.
 */
export function switchPolicy(from: SwitchEnd, to: SwitchEnd, why: SwitchReason): SwitchDecision {
  const plans = from.kind === 'plan_login' && to.kind === 'plan_login' && from.runtime === to.runtime;
  if (why === 'limit') {
    if (plans)
      return {
        policy: 'not_allowed',
        reason: 'a limit that is reached is no reason to use another plan of the same vendor',
      };
    if (sharesAllowance(from, to))
      return { policy: 'not_allowed', reason: 'it draws on the same limit, which is reached' };
  }
  if (plans)
    return { policy: 'one_tap', reason: 'going from one plan of a vendor to another needs your word' };
  return { policy: 'automatic' };
}
