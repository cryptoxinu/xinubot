import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { findOfCard, findsWhere, readFind } from '../finders/rows.ts';
import type { Find, NoticedKind } from '../finders/types.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import { talkOf } from '../scheduler/rows.ts';

/**
 * Things alike, as the owner sees them: all that one piece of work has found, or what the bot noticed about one person or
 * from one sender (R-440).
 */
export type ItemClass = { space: string; class: string } & (
  { kind: 'result'; of: AutomationId } | { kind: 'find'; of: null; who: string | null; what: NoticedKind }
);
type WorkClass = Extract<ItemClass, { kind: 'result' }>;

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
function workOf(r: Reader, id: string): (WorkClass & { threadId: string | null }) | null {
  for (const row of r.prepare('SELECT bot, slug, space, thread_id, origin_thread FROM automations').all([])) {
    const of = { bot: String(row['bot']), slug: String(row['slug']) };
    if (classIdOf(of) !== id) continue;
    const idIn = (name: string): string | null => (typeof row[name] === 'string' ? row[name] : null);
    const threadId = talkOf(r, { threadId: idIn('thread_id'), originThread: idIn('origin_thread') });
    return { space: String(row['space']), kind: 'result', class: id, of, threadId };
  }
  return null;
}
/** What the bot noticed: by its id or by its class. One card of it is a card like any other. */
function findNamed(r: Reader, id: string): Find | null {
  if (id.startsWith('fnd_')) return readFind(r, id);
  if (!CLASS.test(id)) return null;
  return findsWhere(r, 'class = ? ORDER BY created_at DESC, id DESC LIMIT 1', [id])[0] ?? null;
}
const classOfFind = ({ space, class: id, kind, fields }: Find): ItemClass => ({
  ...{ space, kind: 'find', class: id, of: null, what: kind, who: fields.who ?? null },
});
/** Whose talk an item is of. Undefined: there is no such item. */
export function threadOfItem(r: Reader, itemId: string): string | null | undefined {
  const find = findNamed(r, itemId);
  // One that is told by no card yet is of no talk, and every device of the owner may read it.
  if (find !== null) return find.cardId === null ? null : (threadOfItem(r, find.cardId) ?? null);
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
  const find = findNamed(r, itemId) ?? findOfCard(r, itemId);
  if (find !== null) return classOfFind(find);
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
