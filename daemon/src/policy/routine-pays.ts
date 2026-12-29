import { readRun } from '../engine/rows.ts';
import type { Case } from './case.ts';
import { isPurchase } from './hard-blocks.ts';
import { standingOf, standingOrderOf } from './standing-order.ts';
import type { Fired } from './steps.ts';

export const PURCHASE: Fired = { step: 1, ruleId: 'hard.purchase' };

/** The order of the routine names whom this pays and a sum that it is not over: it goes without a question, once in each run. */
export const isPaidByRoutine = (c: Case): boolean =>
  isPurchase(c.a) && c.a.pays !== undefined && standingOrderOf(c, []) !== null;

/** The routine was ordered to pay in this way. What it is not to pay by itself is asked about, and not refused. */
export function paysInRoutine({ a, t, run, isLeftBehind }: Case): boolean {
  if (a.pays === undefined || run.attended || run.mandate !== undefined || isLeftBehind) return false;
  const { bot, automation } = readRun(t, run.rootId);
  return (
    automation !== undefined &&
    standingOf(t, { bot, automation }).some(
      (s) =>
        s.tool === a.tool &&
        s.operation === a.operation &&
        s.account === a.account &&
        s.only?.pays !== undefined,
    )
  );
}
