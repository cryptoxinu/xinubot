import type { Case } from './case.ts';
import { isPurchase } from './hard-blocks.ts';
import { standingOrderOf } from './standing-order.ts';
import type { Fired } from './steps.ts';

export const PURCHASE: Fired = { step: 1, ruleId: 'hard.purchase' };

/** The order of the routine names whom this pays and a sum that it is not over: it goes without a question, once in each run. */
export const isPaidByRoutine = (c: Case): boolean =>
  isPurchase(c.a) && c.a.pays !== undefined && standingOrderOf(c, []) !== null;
