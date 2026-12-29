import { type Reader, readRun } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { isFromOwner } from '../policy/steps.ts';
import type { OrderAnswer } from '../policy/types.ts';
import type { Errand } from './types.ts';

type By = NonNullable<Errand['by']>;

/** A link in mail is a proposal until the judge names the owner's instruction for this form. */
export function orderedBy(r: Reader, runId: string, order?: OrderAnswer): By | null {
  const run = readRun(r, runId);
  const own = `IN (SELECT id FROM devices WHERE ${IN_HAND})`;
  if (order !== undefined) {
    if (order.answer !== 'ordered') return null;
    const source = r
      .prepare(
        `SELECT device_id, created_at FROM messages WHERE id = ? AND role = 'owner' AND source = 'owner'
       AND run_id IN (SELECT id FROM runs WHERE root_id = ?) AND device_id ${own}`,
      )
      .get([order.message, run.rootId]);
    return source === undefined
      ? null
      : {
          device: String(source['device_id']),
          at: Number(source['created_at']),
          message: order.message,
        };
  }
  if (!isFromOwner(r, run)) return null;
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
