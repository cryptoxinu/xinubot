import type { Reader } from '../engine/rows.ts';
import type { PlanRuntime, ProfileState } from './types.ts';

/** Whether one of the owner's own sign-ins may follow another in the middle of a request (R-148). */
export type SwitchPolicy = 'automatic' | 'one_tap' | 'not_allowed';
/** Why the one before is left. A limit that is reached and a vendor that is out are different things. */
export type SwitchReason = 'limit' | 'unavailable';
/** The owner's setting for several plans of one company. `manual` until they choose the other one themselves. */
export const SWITCH_MODES = ['manual', 'automatic'] as const;
export type SwitchMode = (typeof SWITCH_MODES)[number];
export interface SwitchDecision {
  policy: SwitchPolicy;
  /** A line for the owner, unless it is automatic. */
  reason?: string;
}
export type SwitchEnd = Pick<ProfileState, 'provider' | 'kind' | 'runtime' | 'claudeProxy'> & {
  wire?: string;
  allowance?: string | null;
  /** Of a plan: a digest of who is signed in, where its program says so. Two with the same one are one account. */
  account?: string | null;
};

export const CLAUDE_PROXY = 'claude-proxy';
export type AccountGroup = PlanRuntime | typeof CLAUDE_PROXY;

/** The door reserves this series of slugs on the Anthropic wire. A compatible server can have the same label. */
export const isClaudeProxy = (p: SwitchEnd): boolean =>
  p.kind === 'endpoint' &&
  (p.claudeProxy === true || (p.wire === 'anthropic' && /^claude-proxy(?:-\d+)?$/.test(p.provider)));

export const accountGroup = (p: SwitchEnd): AccountGroup | undefined =>
  isClaudeProxy(p) ? CLAUDE_PROXY : p.runtime;

/** The plans between which Xinu Bot may move by itself. Google's terms allow one plan and no move between two (R-714). */
const MAY_SWITCH: ReadonlySet<PlanRuntime> = new Set(['claude', 'codex']);
export const canSwitch = (runtime: PlanRuntime): boolean => MAY_SWITCH.has(runtime);

/** What the owner chose. A row that says nothing that is known here is manual. */
export function switchMode(r: Reader): SwitchMode {
  const row = r.prepare('SELECT switching FROM model_bounds WHERE id = 1').get();
  return row?.['switching'] === 'automatic' ? 'automatic' : 'manual';
}

/** Why a second plan is not asked at a company that allows one (R-714). */
export const ONE_PLAN_ALONE = 'its company allows one plan, and no move between two';
/** Why a plan does not take over from another one: both have one login, or nobody knows that they have two. */
export const SAME_ACCOUNT = 'it is the same account';
export const MAYBE_SAME_ACCOUNT = 'nobody knows whether it is another account';

/**
 * Whether two sign-ins draw on one limit. Where the owner did not name the limits of both, those of one provider do: two
 * keys of one organisation are no more room than one.
 */
export const sharesAllowance = (
  a: Pick<SwitchEnd, 'provider' | 'allowance'>,
  b: Pick<SwitchEnd, 'provider' | 'allowance'>,
): boolean =>
  a.allowance == null || b.allowance == null ? a.provider === b.provider : a.allowance === b.allowance;

/** Two plans of which something says that they are one: the name that the owner gave their limit, or who is signed in. */
const isOnePlan = (a: SwitchEnd, b: SwitchEnd): boolean =>
  (a.allowance != null && a.allowance === b.allowance) || (a.account != null && a.account === b.account);
/** Somebody is known to be signed in at each, and they are two. What nobody knows is no proof of it. */
const areTwoLogins = (a: SwitchEnd, b: SwitchEnd): boolean =>
  a.account != null && b.account != null && a.account !== b.account;

/**
 * A limit is not gone around: never with a sign-in that draws on the same one, and with another plan of the same company
 * only where the owner has chosen `automatic` for that, knowing what its terms say (R-148). An outage is no limit, so
 * another key may take over; from one plan to another the owner is asked, unless they chose `automatic`. For either reason
 * `automatic` goes only to a plan that is known to be of another login. Which sign-in is used first is a setting, and no
 * hop. Whether a space may use the next one is asked elsewhere, whatever this says.
 */
export function switchPolicy(
  from: SwitchEnd,
  to: SwitchEnd,
  why: SwitchReason,
  mode: SwitchMode = 'manual',
): SwitchDecision {
  const plans = from.kind === 'plan_login' && to.kind === 'plan_login' && from.runtime === to.runtime;
  if (plans) {
    if (to.runtime === undefined || !canSwitch(to.runtime))
      return { policy: 'not_allowed', reason: ONE_PLAN_ALONE };
    if (isOnePlan(from, to))
      return {
        policy: 'not_allowed',
        reason: why === 'limit' ? 'it is the same account, whose limit is reached' : SAME_ACCOUNT,
      };
    if (mode === 'automatic')
      return areTwoLogins(from, to)
        ? { policy: 'automatic' }
        : { policy: 'not_allowed', reason: MAYBE_SAME_ACCOUNT };
    return why === 'limit'
      ? {
          policy: 'not_allowed',
          reason: 'a limit that is reached is no reason to use another plan of the same vendor',
        }
      : { policy: 'one_tap', reason: 'going from one plan of a vendor to another needs your word' };
  }
  if (isClaudeProxy(from) && isClaudeProxy(to) && mode === 'manual')
    return { policy: 'not_allowed', reason: 'switching Claude proxy accounts needs your word' };
  if (why === 'limit' && sharesAllowance(from, to))
    return { policy: 'not_allowed', reason: 'it draws on the same limit, which is reached' };
  return { policy: 'automatic' };
}
