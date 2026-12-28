import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';

/** What calls have cost in the owner's month, with what may still come of those that are under way. */
export function spentInMonth(r: Reader, now: number): { all: number; answered: number } {
  const { from } = periodsNow(r, now).month;
  const sum = (sql: string): number => Number(r.prepare(sql).get([from])?.['micro'] ?? 0);
  const answered = sum(
    `SELECT coalesce(sum(coalesce(cost_micro, most_micro)), 0) AS micro FROM call_ins WHERE created_at >= ?`,
  );
  // A sheet that was offered in one month and signed in the next counts in the month of the signature.
  const made = sum(
    `SELECT coalesce(sum(CASE
       WHEN cost_micro IS NOT NULL THEN cost_micro
       WHEN state IN ('signed', 'checked', 'dialling', 'connected') THEN coalesce(sheet ->> '$.mostMicro', 0)
       ELSE 0 END), 0) AS micro FROM calls WHERE coalesce(signed_at, created_at) >= ?`,
  );
  return { all: answered + made, answered };
}
