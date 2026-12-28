import { type Reader, readRun } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { isFromOwner } from '../policy/steps.ts';
import type { Errand } from './types.ts';

type By = NonNullable<Errand['by']>;

/**
 * Who gave the order for a form (rule 1): the owner, with the last that they wrote or answered in this talk on a device in
 * their hand, when a message of theirs began this work. How they call the site is no matter: what they sign is the sheet,
 * and it names the address. Null: a run that began by itself, and then the form is only proposed.
 */
export function orderedBy(r: Reader, runId: string): By | null {
  const run = readRun(r, runId);
  if (!isFromOwner(r, run)) return null;
  const own = `IN (SELECT id FROM devices WHERE ${IN_HAND})`;
  const row = r
    .prepare(
      `SELECT device_id AS device, id AS message, NULL AS card, created_at AS at FROM messages
       WHERE thread_id = ?1 AND role = 'owner' AND source = 'owner' AND device_id ${own}
       UNION ALL
       SELECT resolved_by, NULL, id, resolved_at FROM cards
       WHERE thread_id = ?1 AND kind = 'question' AND state = 'resolved' AND resolved_by ${own}
       ORDER BY at DESC LIMIT 1`,
    )
    .get([run.threadId]);
  if (row === undefined) return null;
  const { device, message, card, at } = row;
  return {
    ...{ device: String(device), at: Number(at) },
    ...(message === null ? { card: String(card) } : { message: String(message) }),
  };
}
