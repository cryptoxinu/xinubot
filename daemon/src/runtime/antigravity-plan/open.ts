import { planDoors } from '../../models/plan-door.ts';
/**
 * The one switch of the owner's Google plan. While it is off nobody is offered the sign-in, no model of it can be chosen
 * and nothing is fetched or started. It goes on once the owner has signed in to it for real, and a talk has run with it
 * whose tool list was ours alone (R-638, R-714).
 */
export const ANTIGRAVITY: { open: boolean } = { open: false };

/** An enabled part that fails before registration still needs a line in Health. */
export const visibleInHealth = (component: string): boolean =>
  component !== 'antigravity-plan' || ANTIGRAVITY.open || planDoors.get('antigravity') !== undefined;
