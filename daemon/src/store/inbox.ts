import type { CardRecord } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { append } from './events.ts';
import { type Open, num, text } from './tx.ts';

/** The kinds that wait for the owner. A digest does when one of its items asks for something. */
const WAITING = [
  'question',
  'draft',
  'approval',
  'challenge',
  'sign_in',
  'proposal',
  'grant_renewal',
  'notice',
];

/** Whether an open card offers the owner an action. The query below says the same to the database. */
export const cardWaits = (c: CardRecord): boolean =>
  WAITING.includes(c.kind) || (c.kind === 'digest' && c.body.items.some((i) => i.asksOwner));

export interface InboxCounts {
  counts: Record<string, number>;
  badge: number;
}
/** Leaves out the threads that are private to another device than the first parameter; null: leaves out none. */
const SHOWN = '(?1 IS NULL OR threads.private_to IS NULL OR threads.private_to = ?1)';

/** Open cards that offer the owner an action, by kind, and the number every client shows, or that one device shows. */
export function countInbox(db: SqlDriver, deviceId: string | null): InboxCounts {
  const cards = db
    .prepare(
      `SELECT kind, count(*) AS n FROM cards JOIN threads ON threads.id = cards.thread_id
       WHERE state = 'open' AND ${SHOWN} AND (kind IN (SELECT value FROM json_each(?2)) OR (kind = 'digest' AND EXISTS (
         SELECT 1 FROM json_each(cards.body, '$.items') WHERE json_extract(value, '$.asksOwner') = 1)))
       GROUP BY kind ORDER BY kind`,
    )
    .all([deviceId, JSON.stringify(WAITING)]);
  // A thread counts when its newest message of the bot lies past its read mark, hidden in the roster or not.
  const unread = db
    .prepare(
      `SELECT count(*) AS n FROM threads WHERE archived_at IS NULL AND ${SHOWN} AND ifnull((
         SELECT max(seq) FROM events WHERE thread_id = threads.id AND type = 'message.created'
           AND json_extract(payload, '$.message.role') = 'bot'), 0)
       > ifnull((SELECT json_extract(value, '$.seq') FROM owner_state WHERE key = 'read:' || threads.id), 0)`,
    )
    .get([deviceId]);
  const counts = Object.fromEntries(cards.map((r) => [text(r, 'kind'), num(r, 'n')]));
  const open = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, badge: open + num(unread ?? { n: 0 }, 'n') };
}

/** Called once at the end of a transaction that touched cards, messages or a read mark. */
export function noteInbox(o: Open): void {
  const now = countInbox(o.db, null);
  const last = o.db
    .prepare("SELECT payload FROM events WHERE type = 'inbox.changed' ORDER BY seq DESC LIMIT 1")
    .get();
  if (last === undefined ? now['badge'] === 0 : text(last, 'payload') === JSON.stringify(now)) return;
  append(o, { type: 'inbox.changed', payload: now });
}
