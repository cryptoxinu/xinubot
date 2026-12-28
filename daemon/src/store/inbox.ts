import type { CardRecord } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { append } from './events.ts';
import { type Open, num, text } from './tx.ts';

/** The kinds that wait for the owner. A digest does while one of its items asks for something, and found files when a run waits for one. */
const WAITING = [
  'question',
  'screen_help',
  'redact_review',
  'file_handoff',
  'secret_form',
  'draft',
  'approval',
  'challenge',
  'sign_in',
  'proposal',
  'grant_renewal',
  'notice',
  'mandate',
  'reminder',
  'files',
];

/** Notices of what was done and can be taken back. Nothing waits for the owner, so they count nowhere. */
const QUIET = [
  ...['files_changed', 'reminder_made', 'reminder_changed', 'daypart_changed'],
  // What was asked for in a talk, and what it says about it (L91a).
  ...['attention_less', 'attention_held'],
  ...['second_opinion', 'second_opinion_over'],
];

/**
 * The steps of an errand at which the owner has the next word. Its card stays open while the bot works on it, and its
 * last press is asked for on a card of its own.
 */
const ERRAND_WAITS: readonly string[] = [
  ...['proposed', 'sheet', 'more', 'class', 'puzzle', 'sign_in', 'view', 'unconfirmed', 'handed_over'],
];

/** The steps of a call at which the owner has the next word. While it runs and once it is over, nothing waits. */
const CALL_WAITS: readonly string[] = ['number', 'code', 'sheet'];

/** Whether an open card offers the owner an action. The query below says the same to the database. */
export const cardWaits = (c: CardRecord): boolean =>
  (c.kind === 'errand' && ERRAND_WAITS.includes(c.body.step)) ||
  (c.kind === 'call' && CALL_WAITS.includes(c.body.step)) ||
  (WAITING.includes(c.kind) &&
    !(c.kind === 'notice' && QUIET.includes(c.body.code)) &&
    !(c.kind === 'files' && c.body.waits !== true)) ||
  (c.kind === 'digest' && c.body.items.some((i) => i.asksOwner && i.done !== true));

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
const UNCARDED = `WHERE proposals.state = 'open' AND NOT (proposals.kind = 'rule' AND proposals.origin = 'owner')
  AND proposals.id NOT IN (SELECT json_extract(body, '$.proposalId') FROM cards WHERE state = 'open' AND kind = 'proposal')`;
// The shared count runs after each proposal. It includes all threads, so it need not decode every source.
const ALL_PROPOSALS = `SELECT count(*) AS n FROM proposals ${UNCARDED}`;
const SHOWN_PROPOSALS = `SELECT count(*) AS n FROM proposals LEFT JOIN threads ON threads.id = ${THREAD_OF_PROPOSAL}
  ${UNCARDED} AND ${SHOWN}`;

/** Open cards that offer the owner an action and proposals that no chat shows, by kind, and the one number that every client shows (rule 30 of L09), or that one device shows. */
export function countInbox(db: SqlDriver, deviceId: string | null): InboxCounts {
  const cards = db
    .prepare(
      `SELECT kind, count(*) AS n FROM cards JOIN threads ON threads.id = cards.thread_id
       WHERE state = 'open' AND threads.archived_at IS NULL AND ${SHOWN} AND (?1 IS NULL OR json_type(cards.body, '$.device.shownTo') IS NULL
         OR ?1 IN (SELECT value FROM json_each(cards.body, '$.device.shownTo')))
         AND NOT (kind = 'notice' AND json_extract(cards.body, '$.code') IN (SELECT value FROM json_each(?3)))
         AND NOT (kind = 'files' AND json_extract(cards.body, '$.waits') IS NOT 1)
         AND (kind IN (SELECT value FROM json_each(?2)) OR (kind = 'digest' AND EXISTS (
         SELECT 1 FROM json_each(cards.body, '$.items') WHERE json_extract(value, '$.asksOwner') = 1
           AND json_extract(value, '$.done') IS NOT 1))
         OR (kind = 'errand' AND json_extract(cards.body, '$.step') IN (SELECT value FROM json_each(?4)))
         OR (kind = 'call' AND json_extract(cards.body, '$.step') IN (SELECT value FROM json_each(?5))))
       GROUP BY kind ORDER BY kind`,
    )
    .all([deviceId, ...[WAITING, QUIET, ERRAND_WAITS, CALL_WAITS].map((x) => JSON.stringify(x))]);
  const counts = Object.fromEntries(cards.map((r) => [text(r, 'kind'), num(r, 'n')]));
  // As many as the inbox has blocks: an unread answer asks for nothing, and what no chat shows has no block.
  const badge = Object.values(counts).reduce((a, b) => a + b, 0);
  const row =
    deviceId === null ? db.prepare(ALL_PROPOSALS).get() : db.prepare(SHOWN_PROPOSALS).get([deviceId]);
  const uncarded = num(row ?? { n: 0 }, 'n');
  if (uncarded > 0) counts['proposal'] = (counts['proposal'] ?? 0) + uncarded;
  return { counts, badge };
}

/** Called once at the end of a transaction that touched cards or proposals. */
export function noteInbox(o: Open): void {
  const now = countInbox(o.db, null);
  const last = o.db
    .prepare("SELECT payload FROM events WHERE type = 'inbox.changed' ORDER BY seq DESC LIMIT 1")
    .get();
  const told = last === undefined ? JSON.stringify({ counts: {}, badge: 0 }) : text(last, 'payload');
  if (told === JSON.stringify(now)) return;
  append(o, { type: 'inbox.changed', payload: now });
}
