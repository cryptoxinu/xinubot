import type { HousePart } from '@xinu/proto';
import type { Acts } from './acts.ts';
import type { Keeper } from './keeper.ts';
import { isOfNow, isWatched } from './model.ts';
import type { PartRow } from './rows.ts';

/** When any value of a part was last said. */
export const lastWord = (row: PartRow): number =>
  row.state.length === 0 ? row.since : Math.max(...row.state.map((s) => s.at));

/**
 * What a part is while the program that speaks with it is not there: nothing is of now (R-537). A way into the house, an
 * alarm and a contact at once, and the rest when that lasts. Undefined: it is as its row says.
 */
export function lostOf(
  row: PartRow,
  { keeper, acts }: { keeper: Keeper; acts: Pick<Acts, 'isAwaited'> },
): Pick<HousePart, 'reach' | 'since'> | undefined {
  // A window that was shut before the start may be open now, and its sensor has not said a word since. Of a thing that is
  // awake nothing old is of now: another part of the same device may have answered.
  const isOld = acts.isAwaited(row.id);
  if (isOld && (row.reach === 'ok' || (row.reach === 'sleeping' && isWatched(row))))
    return { reach: 'lost', since: lastWord(row) };
  const { reach, isReconnecting } = keeper;
  if ((reach !== 'lost' && reach !== 'unsure') || !isOfNow(row.reach)) return undefined;
  if (reach === 'lost' && !isWatched(row) && !isReconnecting) return undefined;
  return { reach: 'lost', since: keeper.lastHere ?? lastWord(row) };
}
