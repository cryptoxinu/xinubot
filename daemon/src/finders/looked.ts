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
  /** The last that were read. A service names one again when it is moved, and nothing is read twice. */
  seen?: string[];
  /** The first look is on: how many it has gone through. */
  first?: { read: number; of: number };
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
