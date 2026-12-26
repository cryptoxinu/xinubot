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
export const putAway = (t: Tx, { space, slug }: At, now: number): void =>
  void t
    .prepare('UPDATE collections SET put_away_at = ? WHERE space = ? AND slug = ?')
    .run([now, space, slug]);
/** It is kept again, and whatever was asked about it is answered with that. */
export const bringBack = (t: Tx, { space, slug }: At): void =>
  void t
    .prepare(
      `UPDATE collections SET put_away_at = NULL, asked_at = NULL
       WHERE space = ? AND slug = ? AND (put_away_at IS NOT NULL OR asked_at IS NOT NULL)`,
    )
    .run([space, slug]);
