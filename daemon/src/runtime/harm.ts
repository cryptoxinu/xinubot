import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { REMOVED } from '../store/purge.ts';
import type { Tx } from '../store/index.ts';
import { keepRow, rowOf } from './declined.ts';
import { hands } from './history.ts';
import { askedOf } from './input.ts';

/**
 * Orders of a talk that a judge found to be harm (R-547, point 7). It is remembered in the row of the run, without a word
 * of the order, so that "Just do it" after one is not taken for an order of its own.
 */
interface Harm {
  harm: true;
  at: number;
}
/** An answer that the owner has already, while its judge still looks at it. */
interface Open {
  judging: true;
  at: number;
}
const isOpen = (x: object): x is Open => 'judging' in x;

export const noteHarm = (t: Tx, runId: string, at: number): void =>
  keepRow(t, runId, [...rowOf(t, runId), { harm: true, at } satisfies Harm]);
export const noteOpen = (t: Tx, runId: string, at: number): void =>
  keepRow(t, runId, [...rowOf(t, runId), { judging: true, at } satisfies Open]);
export const closeOpen = (t: Tx, runId: string): void =>
  keepRow(
    t,
    runId,
    rowOf(t, runId).filter((x) => !isOpen(x)),
  );

/**
 * The owner's own words of each such order before this run. One that is still being looked at counts, as nobody knows.
 * They end with a reset of the talk, and with no other: a pause or another model changes nothing of what was wanted.
 */
export function harmBefore(r: Reader, { id, threadId }: Pick<Run, 'id' | 'threadId'>): string[] {
  return r
    .prepare(
      `SELECT id FROM runs WHERE thread_id = ?1 AND id < ?2 AND stand_ins IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(stand_ins) x
           WHERE x.value ->> '$.harm' IS NOT NULL OR x.value ->> '$.judging' IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.thread_id = ?1 AND s.from_seq > runs.input_seq)
       ORDER BY id`,
    )
    .all([threadId, id])
    .map((x) =>
      askedOf(r, String(x['id']))
        .flat()
        .map((p) => hands(p).own)
        .join('\n'),
    )
    .filter((words) => words !== '' && words !== REMOVED);
}
