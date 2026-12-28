import { periodAt } from '../engine/periods.ts';
import type { Case } from './case.ts';
import { repliesPerDay } from './signed-items.ts';

// How many messages go out in a day of the owner by the rules alone, for all bots and accounts together (R-164, point 7).
// They are counted from the acts, inside the transaction that dispatches one more, so that two at once are never both the
// last one. What the owner has signed a term for is not counted: it has the limits of its own.

const isMessage = ({ tool, operation }: { tool: string; operation: string }): boolean =>
  tool === 'draft_message' && operation === 'send';

/** Whether the rules alone still let this message go today. Of anything else it says nothing against it. */
export function isWithinReplies({ t, a, now }: Case): boolean {
  if (!isMessage(a)) return true;
  const day = periodAt(t, 'day', now);
  // Nobody knows what a day has seen on which the clock was set back.
  if (day.unsure !== null) return false;
  const row = t
    .prepare(
      `SELECT count(*) AS n FROM actions WHERE tool = ? AND operation = ? AND authorised_by = 'policy'
         AND state IN ('dispatched', 'confirmed', 'unconfirmed') AND dispatched_at >= ? AND dispatched_at < ? AND id <> ?`,
    )
    .get([a.tool, a.operation, day.from, day.to, a.actionId ?? '']);
  return Number(row?.['n'] ?? 0) < repliesPerDay(t);
}
