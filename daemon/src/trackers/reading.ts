import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { type ContactTime, addressOf } from './contact-times.ts';

// Which mails and meetings wait to be read for a tracker, and which were.

/** The same words that come again within this time are the same mail. */
const SAME_MS = 2 * 24 * 60 * 60_000;
const KEPT_MS = 90 * 24 * 60 * 60_000;
/** A run that was given one has so long to read it. After that the next run is given it as well. */
const LISTED_MS = 30 * 60_000;
/** So many runs are given one that none has read. */
const MOST_TRIES = 3;
const MOST_WAITING = 200;

/** Where it stands, and no word of it. */
export type Waiting = Pick<ContactTime, 'kind' | 'ref' | 'accountId' | 'at'>;
export interface Shelf {
  space: string;
  extractor: string;
}

/** A connector confirmed the new address of this exact mail. Move the lease in place, never
 * recreating purged work, overwriting another item or taking a lease from a later firing. */
export function moveBookingLease(
  t: Tx,
  space: string,
  by: string,
  prior: string,
  old: Waiting,
  ref: string,
): boolean {
  return (
    t
      .prepare(
        `UPDATE OR IGNORE extracted_items SET ref = ?
         WHERE space = ? AND extractor = 'booking' AND kind = 'mail' AND state = 'open'
           AND account_id = ? AND at = ? AND ref = ? AND listed_by IN (?, ?)`,
      )
      .run([ref, space, old.accountId, old.at, old.ref, by, prior]).changes === 1
  );
}

/** Puts one down to be read, once. */
export function putWaiting(t: Tx, s: Shelf, x: Waiting & { handles: readonly string[] }, now: number): void {
  t.prepare(
    `INSERT OR IGNORE INTO extracted_items (space, extractor, ref, kind, content, account_id, at, state, created_at, pending_handles)
     SELECT ?1, ?2, ?3, ?4, '', ?5, ?6, 'open', ?7, ?8 WHERE (
       SELECT count(*) FROM extracted_items WHERE space = ?1 AND extractor = ?2 AND state = 'open'
         AND pending_desks = '[]') < ${MOST_WAITING}`,
  ).run([
    s.space,
    s.extractor,
    x.ref,
    x.kind,
    x.accountId,
    x.at,
    now,
    JSON.stringify(x.handles.flatMap((h) => addressOf(h) ?? [])),
  ]);
}

/**
 * Hands out the oldest of those that wait, so that what is newer has the last word. Nobody else has them meanwhile, and
 * the current firing gets them again until another takes over. `by`: the firing.
 */
export function takeWaiting(
  t: Tx,
  s: Shelf,
  o: { by: string; most: number; now: number; retry?: { of: string; refs: readonly string[] } },
): Waiting[] {
  // Only a settled run gives up its leases early. A restart of the follow-up keeps the same leases.
  const free = [s.space, s.extractor, o.retry?.of ?? o.now - LISTED_MS, o.by];
  if (o.retry !== undefined) free.push(JSON.stringify(o.retry.refs));
  const available =
    o.retry === undefined
      ? '(listed_at IS NULL OR listed_at <= ?3 OR listed_by = ?4)'
      : 'listed_by IN (?3, ?4) AND ref IN (SELECT value FROM json_each(?5))';
  const isFree = `space = ?1 AND extractor = ?2 AND state = 'open'
     AND ${available}
     AND NOT EXISTS (SELECT 1 FROM json_each(previous_firings) WHERE value = ?4)`;
  // The limit is for unread items. A booking already read can still owe a draft until the landing.
  t.prepare(
    `UPDATE extracted_items SET state = 'failed', pending_handles = '[]'
     WHERE ${isFree} AND pending_desks = '[]' AND listed_by IS NOT ?4 AND tries >= ${MOST_TRIES}`,
  ).run(free);
  // Give waiting drafts another turn behind unread mail. A failed writer must not block a newer cancellation.
  const all = t
    .prepare(
      `SELECT ref, kind, account_id, at FROM extracted_items WHERE ${isFree}
       ORDER BY pending_desks <> '[]', at, ref LIMIT ${o.most}`,
    )
    .all(free);
  const mark = t.prepare(
    `UPDATE extracted_items SET tries = tries + (listed_by IS NOT ?2),
       previous_firings = CASE WHEN listed_by IS NULL OR listed_by = ?2 THEN previous_firings
                               ELSE json_insert(previous_firings, '$[#]', listed_by) END,
       listed_at = ?1, listed_by = ?2
     WHERE space = ?3 AND extractor = ?4 AND ref = ?5`,
  );
  return all.map((row) => {
    const ref = String(row['ref']);
    mark.run([o.now, o.by, s.space, s.extractor, ref]);
    return {
      ...{ kind: row['kind'] === 'event' ? ('event' as const) : ('mail' as const), ref },
      ...{ accountId: String(row['account_id']), at: Number(row['at']) },
    };
  });
}

// Only an unread item can be extracted. A saved run might name one since forgotten or waiting only on drafts.
export function stillWaiting(r: Reader, s: Shelf, ref: string): boolean {
  return (
    r
      .prepare(
        `SELECT 1 FROM extracted_items WHERE space = ? AND extractor = ? AND ref = ?
           AND state = 'open' AND pending_desks = '[]'`,
      )
      .get([s.space, s.extractor, ref]) !== undefined
  );
}

/** Whether this item, or another one with the same words a short while ago, was read before. */
export function wasRead(r: Reader, s: Shelf, w: { ref: string; content?: string; at: number }): boolean {
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM extracted_items WHERE space = ?1 AND extractor = ?2
           AND (state <> 'open' OR pending_desks <> '[]')
           AND (ref = ?3 OR (content <> '' AND content = ?4 AND abs(at - ?5) < ${SAME_MS})) LIMIT 1`,
      )
      .get([s.space, s.extractor, w.ref, w.content ?? '', w.at]) !== undefined
  );
}

/** No run is given it again. `content`: a digest of what stood there, when it was still there. */
export function noteRead(
  t: Tx,
  s: Shelf,
  x: Waiting & { content?: string },
  o: { state: 'done' | 'nothing' | 'failed'; now: number },
): void {
  t.prepare(
    `INSERT INTO extracted_items (space, extractor, ref, kind, content, account_id, at, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (space, extractor, ref)
     DO UPDATE SET pending_handles = '[]', content = excluded.content, state = excluded.state, created_at = excluded.created_at`,
  ).run([s.space, s.extractor, x.ref, x.kind, x.content ?? '', x.accountId, x.at, o.state, o.now]);
  t.prepare(
    "DELETE FROM extracted_items WHERE space = ? AND extractor = ? AND state <> 'open' AND created_at < ?",
  ).run([s.space, s.extractor, o.now - KEPT_MS]);
}
