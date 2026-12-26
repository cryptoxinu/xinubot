import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { AutomationId } from '../scheduler/automation.ts';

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
  WHERE c.id = ? AND c.kind NOT IN ('reminder', 'approval', 'question', 'draft', 'challenge', 'sign_in', 'notice')`;
const OF_RUN = `SELECT h.space, a.bot, a.automation FROM runs r JOIN runs a ON a.id = r.root_id
    JOIN threads h ON h.id = r.thread_id
  WHERE r.id = ? AND a.automation IS NOT NULL`;

/**
 * The class of a card or of the run that answered, by its id. Null for whatever is no result of work that began by
 * itself: what waits for the owner, what they asked for and what they have to know has no "less".
 */
export function classOf(r: Reader, itemId: string): ItemClass | null {
  const row = r.prepare(itemId.startsWith('run_') ? OF_RUN : OF_CARD).get([itemId]);
  if (row === undefined) return null;
  const of = { bot: String(row['bot']), slug: String(row['automation']) };
  return { space: String(row['space']), kind: 'result', class: classIdOf(of), of };
}
export const classIdOf = ({ bot, slug }: AutomationId): string =>
  sha256Hex(`aut:${bot}/${slug}`).slice(0, 32);
