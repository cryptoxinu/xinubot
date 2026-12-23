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

/** Open cards that offer the owner an action, by kind, and the number every client shows. */
function count(o: Open): { counts: Record<string, number>; badge: number } {
  const cards = o.db
    .prepare(
      `SELECT kind, count(*) AS n FROM cards
       WHERE state = 'open' AND (kind IN (SELECT value FROM json_each(?)) OR (kind = 'digest' AND EXISTS (
         SELECT 1 FROM json_each(cards.body, '$.items') WHERE json_extract(value, '$.asksOwner') = 1)))
       GROUP BY kind ORDER BY kind`,
    )
    .all([JSON.stringify(WAITING)]);
  // A thread counts when its newest message of the bot lies past its read mark, hidden in the roster or not.
  const unread = o.db
    .prepare(
      `SELECT count(*) AS n FROM threads WHERE archived_at IS NULL AND ifnull((
         SELECT max(seq) FROM events WHERE thread_id = threads.id AND type = 'message.created'
           AND json_extract(payload, '$.message.role') = 'bot'), 0)
       > ifnull((SELECT json_extract(value, '$.seq') FROM owner_state WHERE key = 'read:' || threads.id), 0)`,
    )
    .get();
  const counts = Object.fromEntries(cards.map((r) => [text(r, 'kind'), num(r, 'n')]));
  const open = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, badge: open + num(unread ?? { n: 0 }, 'n') };
}

/** Called once at the end of a transaction that touched cards, messages or a read mark. */
export function noteInbox(o: Open): void {
  const now = count(o);
  const last = o.db
    .prepare("SELECT payload FROM events WHERE type = 'inbox.changed' ORDER BY seq DESC LIMIT 1")
    .get();
  if (last === undefined ? now['badge'] === 0 : text(last, 'payload') === JSON.stringify(now)) return;
  append(o, { type: 'inbox.changed', payload: now });
}
