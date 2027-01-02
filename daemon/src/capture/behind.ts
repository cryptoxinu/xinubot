import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { findCollection } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';

/** What a card about a tracker is remembered by. */
export const aboutOf = ({ space, slug }: { space: string; slug: string }): string =>
  `tracker:${space}/${slug}`;

const stream = (cardId: string): string => `card:${cardId}`;
const OURS = 'capture:';
const MINUTE_MS = 60_000;
/** What could not be carried out is tried again after so long each time. After the last of them the owner is told. */
const AGAIN_MS: readonly number[] = [1, 5, 15, 60].map((n) => n * MINUTE_MS);

/**
 * What a card of ours is about: a tracker, or the message that waits for an answer. It is kept until it is of no use. Its
 * `position` says how often its answer could not be carried out, and when that is tried again.
 */
export function remember(t: Tx, w: { cardId: string; about: string; now: number }): void {
  t.prepare(
    "INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, '', ?)",
  ).run([`${OURS}${w.about}`, stream(w.cardId), w.now]);
}
export function behind(r: Reader, cardId: string): string | null {
  const row = r
    .prepare('SELECT account_id FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .get([stream(cardId), OURS.length, OURS]);
  return row === undefined ? null : String(row['account_id']).slice(OURS.length);
}
/** The tracker that a card of ours speaks of. */
export function trackerBehind(r: Reader, cardId: string): Collection | null {
  const [, space = '', slug = ''] = /^tracker:([^/]+)\/(.+)$/.exec(behind(r, cardId) ?? '') ?? [];
  return slug === '' ? null : findCollection(r, space, slug);
}
export const forget = (t: Tx, cardId: string): void =>
  void t
    .prepare('DELETE FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .run([stream(cardId), OURS.length, OURS]);

interface Waiting {
  id: string;
  tries: number;
  /** Not before this moment. */
  at: number;
}
const waiting = (r: Reader): Waiting[] =>
  r
    .prepare(
      `SELECT c.id, x.position FROM cards c JOIN cursors x ON x.stream = 'card:' || c.id
       WHERE x.account_id LIKE '${OURS}%' AND c.kind = 'question' AND c.state <> 'open' ORDER BY c.rowid`,
    )
    .all()
    .map((row) => ({ id: String(row['id']), ...triesIn(row['position']) }));
function triesIn(position: unknown): Pick<Waiting, 'tries' | 'at'> {
  const [tries = 0, at = 0] = String(position).split('@').map(Number);
  return { tries, at };
}
/** The questions of ours that somebody has settled, and whose answer nobody has carried out yet. */
export const settled = (r: Reader): string[] => waiting(r).map((x) => x.id);
/** Those of them whose time has come. A clock that was put back holds none of them up for longer than the longest wait. */
export const due = (r: Reader, now: number): string[] =>
  waiting(r).flatMap(({ id, tries, at }) => (at <= now || at > now + (AGAIN_MS[tries - 1] ?? 0) ? [id] : []));
/** It could not be carried out. False: that was the last time, and nobody tries it again. */
export function postponed(t: Tx, cardId: string, now: number): boolean {
  const row = t
    .prepare('SELECT position FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .get([stream(cardId), OURS.length, OURS]);
  const { tries } = triesIn(row?.['position'] ?? '');
  const wait = AGAIN_MS[tries];
  if (row === undefined || wait === undefined) return false;
  t.prepare('UPDATE cursors SET position = ? WHERE stream = ? AND substr(account_id, 1, ?) = ?').run([
    ...[`${tries + 1}@${now + wait}`, stream(cardId), OURS.length, OURS],
  ]);
  return true;
}
