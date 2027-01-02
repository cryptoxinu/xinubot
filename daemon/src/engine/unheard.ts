import type { Tx } from '../store/index.ts';
import { runsOfOrder } from './again.ts';

// What the owner says with the name of who is to answer it is for that one (R-736). When that one could not be had, no
// other model is given those words: not by the talk, not by the memory, and not by a search. Once it has answered, or has
// turned the order down, they are a part of the talk like all else.

/** In SQL: a model has answered since this message `m`, before the owner said anything else to the same run. */
const HEARD = `EXISTS (SELECT 1 FROM steps hs WHERE hs.run_id IN ${runsOfOrder('m.run_id')}
  AND hs.kind = 'model' AND hs.session_id IS NOT NULL AND hs.status = 'done' AND hs.started_at >= m.created_at
  AND NOT EXISTS (SELECT 1 FROM messages hx WHERE hx.run_id = m.run_id AND hx.role = 'owner' AND hx.n > m.n
    AND hx.created_at <= hs.started_at))`;
/**
 * In SQL: this message `m` was for one model alone, which has never answered it. The run that took it has written that down
 * (`named`), so it holds also when the sign-in of that model is gone.
 */
export const FOR_ONE_ELSE = `EXISTS (SELECT 1 FROM runs hr WHERE hr.id = m.run_id AND hr.named <> '[]' AND hr.handled_by IS NULL
  AND m.id IN (SELECT value FROM json_each(hr.named)) AND NOT ${HEARD})`;

type Reader = Pick<Tx, 'prepare'>;
/** Those of these messages that are so. */
export const unheardOf = (r: Reader, ids: readonly string[]): Set<string> =>
  new Set(
    ids.length === 0
      ? []
      : r
          .prepare(
            `SELECT m.id FROM messages m WHERE m.id IN (SELECT value FROM json_each(?)) AND ${FOR_ONE_ELSE}`,
          )
          .all([JSON.stringify(ids)])
          .map((m) => String(m['id'])),
  );
/** Whether nobody has answered this message yet, for one that no run has written down as being for one model alone. */
export const isUnanswered = (r: Reader, messageId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m LEFT JOIN runs hr ON hr.id = m.run_id
       WHERE m.id = ? AND hr.handled_by IS NULL AND NOT ${HEARD}`,
    )
    .get([messageId]) !== undefined;

/** What a run has written down of its messages: those that are for one model alone, whether it has answered or not. */
export const namedIn = (r: Reader, runId: string): string[] =>
  JSON.parse(
    String(r.prepare('SELECT named FROM runs WHERE id = ?').get([runId])?.['named'] ?? '[]'),
  ) as string[];
/** Keeps with a run which of its messages are for one model alone. */
export function keepNamed(t: Tx, runId: string, messageIds: readonly string[]): void {
  const before = namedIn(t, runId);
  const named = [...new Set([...before, ...messageIds])];
  if (named.length > before.length)
    t.prepare('UPDATE runs SET named = ? WHERE id = ?').run([JSON.stringify(named), runId]);
}
