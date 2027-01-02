import type { Reader } from '../engine/rows.ts';
import { findCollection } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';
import { behind, trackerBehind } from './behind.ts';

/**
 * The tracker that a card tells of: the one whose row it has written, or that it says something about. `tracker` is null when
 * that is gone, or when the card is about more than one of them. Null: the card is about no tracker.
 */
export function trackerOfCard(r: Reader, cardId: string): { tracker: Collection | null } | null {
  const [row, ...more] = r
    .prepare(
      `SELECT DISTINCT x.space, x.collection FROM record_history h JOIN records x ON x.id = h.record_id
       WHERE h.change_id = ?`,
    )
    .all([cardId]);
  if (row !== undefined)
    return {
      tracker: more.length > 0 ? null : findCollection(r, String(row['space']), String(row['collection'])),
    };
  return behind(r, cardId) === null ? null : { tracker: trackerBehind(r, cardId) };
}
