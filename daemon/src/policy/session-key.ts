import type { Reader } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';

/**
 * The approval key whose holder opened the app in which this was ordered (R-703). What stays in force after the work, as a
 * routine, hangs on that key as on a signature of it: with a lost device it ends. Null: no such order allowed the action.
 */
export function sessionKeyOf(
  r: Reader,
  a: Pick<Action, 'authorisedBy' | 'decision' | 'facts'>,
): string | null {
  const { own } = a.facts;
  if (a.authorisedBy !== 'policy' || own === undefined) return null;
  if (!a.decision.rules.some((x) => x.ruleId === 'order.session')) return null;
  const row = r
    .prepare(
      `SELECT k.key_id FROM messages m JOIN devices d ON d.id = m.device_id JOIN approval_keys k ON k.device_id = d.id
       WHERE m.id = ? AND d.state = 'enrolled' AND k.state = 'active' ORDER BY k.created_at DESC LIMIT 1`,
    )
    .get([own.message]);
  return typeof row?.['key_id'] === 'string' ? row['key_id'] : null;
}
