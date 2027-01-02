import { planDoors } from '../../models/plan-door.ts';
/**
 * The one switch of the owner's Google plan. While it is off nobody is offered the sign-in, no model of it can be
 * chosen and nothing is fetched or started. On since 2027-01-01 by the owner's decision. Still owed: a real sign-in of
 * the owner, and a talk with it whose tool list was ours alone (R-638, R-714).
 */
export const ANTIGRAVITY: { open: boolean } = { open: true };

/** An enabled part that fails before registration still needs a line in Health. */
export const visibleInHealth = (component: string): boolean =>
  component !== 'antigravity-plan' || ANTIGRAVITY.open || planDoors.get('antigravity') !== undefined;
