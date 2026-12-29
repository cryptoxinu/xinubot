import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** Where the look at one mail account stands. Ids and times alone: no word of a mail. */
export interface Looked {
  position: string;
  /** Up to when what was sent has been seen. */
  sentTo: number;
  /** When the last whole look began. */
  at: number;
  /** What is still to be read. */
  pending: string[];
  /** The first look is on: how many it has gone through. `isCut`: there was more than one look takes. */
  first?: { read: number; of: number; isCut?: true };
  /** Read and not settled: nobody has judged it, or it could not be read. It is asked for again, less and less often. */
  later?: Later[];
  /** What was sent and seen in the last hour, in which a service still brings what was sent before. */
  seen?: string[];
  /** So many looks in a row could read nothing at all. */
  blank?: number;
}
export interface Later {
  id: string;
  tries: number;
  at: number;
}
const HOUR = 60 * 60_000;
const LONGEST = 24 * HOUR;
/** Three days, after which what it says is hardly news. */
const MOST_TRIES = 6;
/** When one is tried again that came to nothing, or null when that was the last time. */
export function againAt(id: string, tries: number, now: number): Later | null {
  return tries >= MOST_TRIES
    ? null
    : { id, tries, at: now + Math.min(LONGEST, HOUR * 4 ** Math.max(0, tries - 1)) };
}
export const STREAM = 'finders';
export function lookedAt(r: Reader, accountId: string): Looked | null {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([accountId, STREAM]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as Looked);
}
export function keepLook(t: Tx, accountId: string, l: Looked, now: number): void {
  // An account that was taken away while it was read leaves nothing behind.
  if (t.prepare('SELECT 1 AS n FROM accounts WHERE id = ?').get([accountId]) === undefined) return;
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([accountId, STREAM, JSON.stringify(l), now]);
}
export const isBeingLookedThrough = (r: Reader, accountId: string | null): boolean =>
  accountId !== null && lookedAt(r, accountId)?.first !== undefined;
