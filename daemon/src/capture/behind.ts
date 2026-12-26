import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** What a card about a tracker is remembered by. */
export const aboutOf = ({ space, slug }: { space: string; slug: string }): string =>
  `tracker:${space}/${slug}`;

const stream = (cardId: string): string => `card:${cardId}`;
const OURS = 'capture:';

/** What a card of ours is about: a tracker, or the message that waits for an answer. It is kept until it is of no use. */
export function remember(t: Tx, w: { cardId: string; about: string; now: number }): void {
  t.prepare(
    "INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, '', ?)",
  ).run([`${OURS}${w.about}`, stream(w.cardId), w.now]);
}
export function behind(r: Reader, cardId: string): string | null {
  const row = r.prepare('SELECT account_id FROM cursors WHERE stream = ?').get([stream(cardId)]);
  const about = String(row?.['account_id'] ?? '');
  return about.startsWith(OURS) ? about.slice(OURS.length) : null;
}
export const forget = (t: Tx, cardId: string): void =>
  void t
    .prepare('DELETE FROM cursors WHERE stream = ? AND substr(account_id, 1, ?) = ?')
    .run([stream(cardId), OURS.length, OURS]);

/** The questions of ours that somebody has settled, and that nobody has looked at since. */
export const settled = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT c.id FROM cards c JOIN cursors x ON x.stream = 'card:' || c.id
       WHERE x.account_id LIKE '${OURS}%' AND c.kind = 'question' AND c.state <> 'open' ORDER BY c.rowid`,
    )
    .all()
    .map((row) => String(row['id']));
