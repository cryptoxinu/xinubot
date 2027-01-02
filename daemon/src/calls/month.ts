import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';

/** Everything that calls pay for stands under one of these steps: a call, a look-up before a sheet, and a code. */
const OF_CALLS = `(step_id GLOB 'call:act_*' OR step_id GLOB 'call_lookup:*' OR step_id GLOB 'call_code:*')`;
/** The step of a call has its id behind the word, and what was booked later has one more word behind that. */
const ANSWERED = `(step_id GLOB 'call:act_*' AND substr(step_id, 6, 30) IN (SELECT call_id FROM call_ins))`;

/**
 * What calls have cost in the owner's month, with what is still held for those that are under way. It is read where the
 * money itself is booked, so each charge counts, and counts once: also a code, a look-up that failed, and words that were
 * made for a line that was busy.
 */
export function spentInMonth(r: Reader, now: number): { all: number; answered: number } {
  const { from } = periodsNow(r, now).month;
  const sum = (which: string): number =>
    Number(
      r
        .prepare(
          `SELECT (SELECT coalesce(sum(cost_micro), 0) FROM usage WHERE created_at >= ? AND ${which})
             + (SELECT coalesce(sum(amount_micro), 0) FROM reservations WHERE state = 'held' AND ${which}) AS micro`,
        )
        .get([from])?.['micro'] ?? 0,
    );
  return { all: sum(OF_CALLS), answered: sum(ANSWERED) };
}
