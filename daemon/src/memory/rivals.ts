import type { Tx } from '../store/index.ts';
import type { Day } from './dates.ts';
import type { Reader } from './types.ts';

/** Whether a row `f` is tied to one that speaks of the same thing and may not hold beside it. */
export const isTied = (f: string): string =>
  `EXISTS (SELECT 1 FROM fact_rivals v WHERE v.older = ${f}.id OR v.newer = ${f}.id)`;

/** This row with all that stands against it, and what each of them took the place of or gave way to. */
export const lineOf = (r: Reader, id: string): string[] =>
  r
    .prepare(
      `WITH RECURSIVE line(id) AS (VALUES (?)
         UNION SELECT v.newer FROM line JOIN fact_rivals v ON v.older = line.id
         UNION SELECT v.older FROM line JOIN fact_rivals v ON v.newer = line.id
         UNION SELECT f.id FROM line JOIN facts f ON f.superseded_by = line.id
         UNION SELECT f.superseded_by FROM line JOIN facts f ON f.id = line.id WHERE f.superseded_by IS NOT NULL)
       SELECT id FROM line`,
    )
    .all([id])
    .map((x) => String(x['id']));

export interface Tie {
  older: string;
  newer: string;
  /** The day from which the newer one holds, where that is still to come. */
  from: Day | null;
}
export const tiesOf = (r: Reader, ids: readonly string[]): Tie[] =>
  r
    .prepare(
      `SELECT older, newer, from_day FROM fact_rivals WHERE older IN (SELECT value FROM json_each($ids))
         OR newer IN (SELECT value FROM json_each($ids))`,
    )
    .all({ ids: JSON.stringify(ids) })
    .map((x) => ({
      ...{ older: String(x['older']), newer: String(x['newer']) },
      from: x['from_day'] === null ? null : String(x['from_day']),
    }));

export function tie(t: Tx, { older, newer, from }: Tie, now: number): void {
  t.prepare(
    `INSERT INTO fact_rivals (older, newer, from_day, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (older, newer) DO UPDATE SET from_day = coalesce(excluded.from_day, from_day)`,
  ).run([older, newer, from, now]);
}
/** Of two rows that both hold, as the owner has said. Each is given with what it took the place of. */
export function untie(t: Tx, one: readonly string[], other: readonly string[]): void {
  t.prepare(
    `DELETE FROM fact_rivals WHERE
       (older IN (SELECT value FROM json_each($one)) AND newer IN (SELECT value FROM json_each($other)))
       OR (older IN (SELECT value FROM json_each($other)) AND newer IN (SELECT value FROM json_each($one)))`,
  ).run({ one: JSON.stringify(one), other: JSON.stringify(other) });
}
