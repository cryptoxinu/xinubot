import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import { talkOf } from '../scheduler/rows.ts';

/** Things alike, as the owner sees them: all that one piece of work has found (R-440). */
export interface ItemClass {
  space: string;
  kind: 'result';
  class: string;
  of: AutomationId;
}

const OF_CARD = `SELECT h.space, o.bot, o.automation FROM cards c JOIN threads h ON h.id = c.thread_id
    LEFT JOIN deliveries d ON d.card_id = c.id
    LEFT JOIN runs r ON r.id = c.run_id LEFT JOIN runs a ON a.id = r.root_id
    JOIN occurrences o ON o.id = ifnull(d.occurrence_id, a.occurrence_id)
  WHERE c.id = ? AND c.kind NOT IN ('reminder', 'approval', 'question', 'screen_help', 'secret_form', 'redact_review',
      'file_handoff', 'draft', 'challenge', 'sign_in', 'notice')
    AND NOT (c.kind = 'files' AND json_extract(c.body, '$.waits') IS 1)`;
const OF_RUN = `SELECT h.space, a.bot, a.automation FROM runs r JOIN runs a ON a.id = r.root_id
    JOIN threads h ON h.id = r.thread_id
  WHERE r.id = ? AND a.automation IS NOT NULL`;

const CLASS = /^[0-9a-f]{32}$/;
/** A piece of work and the talk it is of, found again by its class. Null when it is there no more. */
function workOf(r: Reader, id: string): (ItemClass & { threadId: string | null }) | null {
  for (const row of r.prepare('SELECT bot, slug, space, thread_id, origin_thread FROM automations').all([])) {
    const of = { bot: String(row['bot']), slug: String(row['slug']) };
    if (classIdOf(of) !== id) continue;
    const idIn = (name: string): string | null => (typeof row[name] === 'string' ? row[name] : null);
    const threadId = talkOf(r, { threadId: idIn('thread_id'), originThread: idIn('origin_thread') });
    return { space: String(row['space']), kind: 'result', class: id, of, threadId };
  }
  return null;
}
/** Whose talk an item is of. Undefined: there is no such item. */
export function threadOfItem(r: Reader, itemId: string): string | null | undefined {
  if (CLASS.test(itemId)) return workOf(r, itemId)?.threadId;
  const row = r
    .prepare('SELECT thread_id FROM cards WHERE id = ?1 UNION ALL SELECT thread_id FROM runs WHERE id = ?1')
    .get([itemId]);
  return row === undefined ? undefined : String(row['thread_id']);
}

/**
 * The class of a card or of the run that answered, by its id, or the class itself by its own. Null for whatever is no result of work that began by
 * itself: what waits for the owner, what they asked for and what they have to know has no "less".
 */
export function classOf(r: Reader, itemId: string): ItemClass | null {
  if (CLASS.test(itemId)) {
    const found = workOf(r, itemId);
    return found === null ? null : { space: found.space, kind: found.kind, class: itemId, of: found.of };
  }
  const row = r.prepare(itemId.startsWith('run_') ? OF_RUN : OF_CARD).get([itemId]);
  if (row === undefined) return null;
  const of = { bot: String(row['bot']), slug: String(row['automation']) };
  return { space: String(row['space']), kind: 'result', class: classIdOf(of), of };
}
export const classIdOf = ({ bot, slug }: AutomationId): string =>
  sha256Hex(`aut:${bot}/${slug}`).slice(0, 32);
