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
  'mandate',
  'reminder',
];

/** Notices of what was done and can be taken back. Nothing waits for the owner, so they count nowhere. */
const QUIET = ['files_changed', 'reminder_made'];

/** Whether an open card offers the owner an action. The query below says the same to the database. */
export const cardWaits = (c: CardRecord): boolean =>
  (WAITING.includes(c.kind) && !(c.kind === 'notice' && QUIET.includes(c.body.code))) ||
  (c.kind === 'digest' && c.body.items.some((i) => i.asksOwner));

export interface InboxCounts {
  counts: Record<string, number>;
  badge: number;
}
/** Leaves out the threads that are private to another device than the first parameter; null: leaves out none. */
const SHOWN = '(?1 IS NULL OR threads.private_to IS NULL OR threads.private_to = ?1)';

/** In a query on `proposals`: the thread that asked, or that of the run that did. Null: nobody's thread. */
export const THREAD_OF_PROPOSAL = `ifnull(json_extract(proposals.source, '$.threadId'),
  (SELECT thread_id FROM runs WHERE id = json_extract(proposals.source, '$.runId')))`;
/** A change of the rules that the owner began waits on the sheet of the phone that began it. */
const UNCARDED = `SELECT count(*) AS n FROM proposals LEFT JOIN threads ON threads.id = ${THREAD_OF_PROPOSAL}
  WHERE proposals.state = 'open' AND NOT (proposals.kind = 'rule' AND proposals.origin = 'owner') AND ${SHOWN}
    AND proposals.id NOT IN (SELECT json_extract(body, '$.proposalId') FROM cards WHERE state = 'open' AND kind = 'proposal')`;

/** Open cards that offer the owner an action and proposals that no chat shows, by kind, and the number every client shows, or that one device shows. */
export function countInbox(db: SqlDriver, deviceId: string | null): InboxCounts {
  const cards = db
    .prepare(
      `SELECT kind, count(*) AS n FROM cards JOIN threads ON threads.id = cards.thread_id
       WHERE state = 'open' AND ${SHOWN} AND (?1 IS NULL OR json_type(cards.body, '$.device.shownTo') IS NULL
         OR ?1 IN (SELECT value FROM json_each(cards.body, '$.device.shownTo')))
         AND NOT (kind = 'notice' AND json_extract(cards.body, '$.code') IN (SELECT value FROM json_each(?3)))
         AND (kind IN (SELECT value FROM json_each(?2)) OR (kind = 'digest' AND EXISTS (
         SELECT 1 FROM json_each(cards.body, '$.items') WHERE json_extract(value, '$.asksOwner') = 1)))
       GROUP BY kind ORDER BY kind`,
    )
    .all([deviceId, JSON.stringify(WAITING), JSON.stringify(QUIET)]);
  // A thread counts when its newest message of the bot lies past its read mark, hidden in the roster or not. What bots
  // say to each other calls nobody: the one that asked tells the owner, and in another space it cannot.
  const unread = db
    .prepare(
      `SELECT count(*) AS n FROM threads WHERE archived_at IS NULL AND ${SHOWN} AND ifnull((
         SELECT seq FROM events WHERE thread_id = threads.id AND type = 'message.created'
           AND json_extract(payload, '$.message.role') = 'bot' AND NOT EXISTS (SELECT 1 FROM runs
             WHERE runs.id = json_extract(payload, '$.message.runId') AND (runs.link IN ('consult', 'spawn')
               OR runs.link = 'handoff' AND runs.space = (SELECT p.space FROM runs p WHERE p.id = runs.parent_id)))
           ORDER BY seq DESC LIMIT 1), 0)
       > ifnull((SELECT json_extract(value, '$.seq') FROM owner_state WHERE key = 'read:' || threads.id), 0)`,
    )
    .get([deviceId]);
  const counts = Object.fromEntries(cards.map((r) => [text(r, 'kind'), num(r, 'n')]));
  const uncarded = num(db.prepare(UNCARDED).get([deviceId]) ?? { n: 0 }, 'n');
  if (uncarded > 0) counts['proposal'] = (counts['proposal'] ?? 0) + uncarded;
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
