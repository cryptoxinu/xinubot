import { createHash } from 'node:crypto';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';

// Where the reading of a mailbox has come to. It stands in `cursors`, which goes with its account and with a restore.

/** What a mailbox was read up to. */
export interface Position {
  /** In the words of the provider. */
  position: string;
  /** When the last look that worked began. */
  at: number;
  /** Whose sign-in it was. The place in the mailbox of somebody else says nothing of this one. */
  binding: number;
  /** Whether anything waited for new mail then. What came while nothing did is no news later. */
  watched: boolean;
}
const STREAM = 'mail.inbox';
/** Which mails were handed on already. In a row of its own, as it is long and changes only with a new mail. */
const SEEN = 'mail.seen';
/** A week of nearly three hundred a day, each with up to two names, after which the provider knows the position itself. */
const MOST_SEEN = 4000;

const rowOf = (r: Reader, id: string, stream: string): string | null => {
  const row = r.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get([id, stream]);
  return row === undefined ? null : String(row['position']);
};
const write = (t: Tx, id: string, stream: string, value: string, now: number): void => {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([id, stream, value, now]);
};

export function positionOf(r: Reader, id: string): Position | null {
  const text = rowOf(r, id, STREAM);
  return text === null ? null : (JSON.parse(text) as Position);
}
/** Of every account that has one. */
export const positions = (r: Reader): [id: string, p: Position][] =>
  r
    .prepare('SELECT account_id, position FROM cursors WHERE stream = ?')
    .all([STREAM])
    .map((x) => [String(x['account_id']), JSON.parse(String(x['position'])) as Position]);
export const putPosition = (t: Tx, id: string, p: Position, now: number): void =>
  write(t, id, STREAM, JSON.stringify(p), now);

/** A short name for an id that can be long. It names nothing outside of one account. */
const short = (itemId: string): string =>
  createHash('sha256').update(itemId).digest('base64url').slice(0, 16);
const seenIn = (r: Reader, id: string): string[] => JSON.parse(rowOf(r, id, SEEN) ?? '[]') as string[];

/** Those of these mails that nobody was told of yet, each once. */
export function unseen(r: Reader, id: string, itemIds: readonly string[]): string[] {
  const seen = new Set(seenIn(r, id));
  return [...new Set(itemIds)].filter((x) => !seen.has(short(x)));
}
export function putSeen(t: Tx, id: string, itemIds: readonly string[], now: number): void {
  if (itemIds.length === 0) return;
  write(t, id, SEEN, JSON.stringify([...seenIn(t, id), ...itemIds.map(short)].slice(-MOST_SEEN)), now);
}
/** The mailbox is another one now. */
export function forgetSeen(t: Tx, id: string): void {
  t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([id, SEEN]);
}
