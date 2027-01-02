import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Collection } from './types.ts';

type At = Pick<Collection, 'space' | 'slug'>;

/** The trackers of a space that are put away: their rows stay, and no sentence becomes a row of them. */
export const atRest = (r: Reader, space: string): Set<string> =>
  new Set(
    r
      .prepare('SELECT slug FROM collections WHERE space = ? AND put_away_at IS NOT NULL')
      .all([space])
      .map((x) => String(x['slug'])),
  );
/** What a tracker was asked about its end. */
export interface Asked {
  /** When the owner was last asked, or said that it goes on. */
  at: number | null;
  /** The question that waits for them. */
  card: string | null;
}
export function askedOf(r: Reader, { space, slug }: At): Asked {
  const row = r
    .prepare('SELECT asked_at, asked_card FROM collections WHERE space = ? AND slug = ?')
    .get([space, slug]);
  const [at, card] = [row?.['asked_at'], row?.['asked_card']];
  return { at: typeof at === 'number' ? at : null, card: typeof card === 'string' ? card : null };
}
/** Whether a card asks if a tracker is still kept. It is one row and never makes a sound (R-454). */
export const asksOfEnd = (r: Reader, cardId: string): boolean =>
  r.prepare('SELECT 1 AS n FROM collections WHERE asked_card = ?').get([cardId]) !== undefined;

export const askedOn = (t: Tx, { space, slug }: At, cardId: string, now: number): void =>
  void t
    .prepare('UPDATE collections SET asked_at = ?, asked_card = ? WHERE space = ? AND slug = ?')
    .run([now, cardId, space, slug]);
/** Its question has its answer by other means, and stands open no longer. */
function closeQuestion(t: Tx, at: At): void {
  const { card } = askedOf(t, at);
  if (card === null) return;
  if (t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined)
    t.updateCard(card, { state: 'superseded' });
}
export function putAway(t: Tx, at: At, now: number): void {
  closeQuestion(t, at);
  t.prepare('UPDATE collections SET put_away_at = ?, asked_card = NULL WHERE space = ? AND slug = ?').run([
    ...[now, at.space, at.slug],
  ]);
}
/** It is kept again, and whatever was asked about it is answered with that. */
export function bringBack(t: Tx, at: At, now: number): void {
  closeQuestion(t, at);
  t.prepare(
    `UPDATE collections SET put_away_at = NULL, asked_at = ?, asked_card = NULL
     WHERE space = ? AND slug = ? AND (put_away_at IS NOT NULL OR asked_card IS NOT NULL)`,
  ).run([now, at.space, at.slug]);
}
