import type { Reader } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';

/** So many times the owner says yes to one thing before a card names the way to say it once and for all (R-699, point 4). */
const TIMES = 3;
/** Acts of long ago say little about today. */
const WITHIN_MS = 60 * 24 * 60 * 60_000;

export const STANDING = 'You have said yes to this several times. "From now on" lets it go without asking.';

const SAME = `a.bot = ?1 AND a.space = ?2 AND a.tool = ?3 AND a.operation = ?4 AND a.id <> ?5
  AND json_extract(a.facts, '$.subject') IS ?6`;

/**
 * Whether the card of this action offers to make the owner's yes a standing one: they gave it again and again, for the
 * same act of the same bot at the same place, and no card has offered it before. One that ran out unanswered may never
 * have been seen, so it does not count. The sentence only names a button that is there.
 */
export function offersStanding(r: Reader, a: Action, now: number): boolean {
  const { subject } = a.facts;
  const same = [a.bot, a.space, a.tool, a.operation, a.id, subject === null ? null : JSON.stringify(subject)];
  const said = r
    .prepare(
      `SELECT count(DISTINCT a.id) AS n FROM approvals p JOIN actions a ON a.id = p.action_id
       WHERE p.decision IN ('once', 'task') AND p.created_at > ?7 AND ${SAME}`,
    )
    .get([...same, now - WITHIN_MS]);
  if (Number(said?.['n'] ?? 0) < TIMES) return false;
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM actions a WHERE json_extract(a.offer, '$.standing') = 1 AND ${SAME}
           AND EXISTS (SELECT 1 FROM cards c WHERE c.action_id = a.id AND c.kind = 'approval'
             AND (c.state = 'open' OR c.resolved_by IS NOT NULL)) LIMIT 1`,
      )
      .get(same) === undefined
  );
}
