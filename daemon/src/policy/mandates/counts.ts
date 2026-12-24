import { type StoredPeriod, countingTime, periodAt } from '../../engine/periods.ts';
import type { Reader } from '../../engine/rows.ts';
import { recipientsOf, sendTargetOf } from '../case.ts';
import { type GrantRow } from '../grants.ts';
import { termLimits } from '../registries.ts';
import type { StoredFacts } from '../types.ts';

/** Uses of one act: a use for each person it reaches, and one where it reaches none by name (R-156, point 4). */
export function usesOf(target: Record<string, never>, facts: Partial<StoredFacts>): number {
  const send = 'purged' in target ? null : sendTargetOf(target);
  return Math.max(1, recipientsOf(send, facts.recipients ?? []).length);
}

/** What went out under this term in that time, by whichever signature of it: counted from the acts, never from a counter. */
export function usedIn(r: Reader, line: string, p: StoredPeriod): number {
  if (p.unsure) return Infinity;
  const rows = r
    .prepare(
      `SELECT target, facts FROM actions
       WHERE authorised_by IN (SELECT 'grant:' || id FROM grants WHERE id = :line OR line = :line)
         AND authorised_by LIKE 'grant:%' AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND dispatched_at >= :from AND dispatched_at < :to`,
    )
    .all({ line, from: p.from, to: p.to });
  return rows.reduce(
    (n, x) =>
      n +
      usesOf(
        JSON.parse(String(x['target'])) as Record<string, never>,
        JSON.parse(String(x['facts'])) as Partial<StoredFacts>,
      ),
    0,
  );
}
export const usedToday = (r: Reader, line: string, now: number): number =>
  usedIn(r, line, periodAt(r, 'day', countingTime(r, now)));

/** How often a day the term may be used, and by which number that is decided: its own, or a limit around it. */
export function perDayOf(
  r: Reader,
  g: Pick<GrantRow, 'body' | 'perDay'>,
  kind: string | null,
): { perDay: number; limit: string } | null {
  const { tool, operation, bot, space } = g.body;
  const all = termLimits({ tool, operation, kind }).flatMap((fn) => fn(r, { bot, space }) ?? []);
  if (g.perDay !== undefined) all.push({ perDay: g.perDay, limit: 'per_day' });
  return all.sort((a, b) => a.perDay - b.perDay)[0] ?? null;
}

/** How often the last step of an errand went out under this term. */
export function submitsOf(r: Reader, line: string): number {
  const row = r
    .prepare(
      `SELECT count(*) AS n FROM actions
       WHERE authorised_by IN (SELECT 'grant:' || id FROM grants WHERE id = :line OR line = :line)
         AND authorised_by LIKE 'grant:%' AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND EXISTS (SELECT 1 FROM json_each(decision, '$.rules') x
                     WHERE json_extract(x.value, '$.ruleId') = 'floor.errand')`,
    )
    .get({ line });
  return Number(row?.['n']);
}
