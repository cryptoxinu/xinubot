import type { EditRow, OnlineEdit, OpenEdit } from '../journal.ts';
import type { Changed } from '../editor.ts';
import type { OnlinePlan, Watched } from './steps.ts';

/** What a look has found of an edit of which nobody knew. Null: nobody can say it. */
export type Found = 'whole' | 'part' | 'none' | null;

/** A watch groups identical typed rows. Their positions can change, but their numbers still count. */
function rowsIn(watched: readonly Watched[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const w of watched) {
    if (w.is !== 'rows') continue;
    for (const [i, row] of w.rows.entries()) {
      if (row.length === 0) continue;
      const key = JSON.stringify([w.sheetId, row]);
      counts.set(key, (counts.get(key) ?? 0) + (w.wanted[i] ?? 1));
    }
  }
  return counts;
}
/**
 * Whether this would do once more what that edit was to do: put the same rows in, take out or move the same ones, or lay
 * the same copy beside the file. A value that is set twice is the same value, so it does not count.
 */
export function repeatOf(
  next: { plan: OnlinePlan } | { copy: Changed; tag: string },
  {
    online,
    afterTag,
    beforeTag,
    diff,
  }: Pick<EditRow, 'afterTag' | 'beforeTag' | 'diff'> & { online: OnlineEdit },
): 'whole' | 'overlap' | null {
  const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if ('copy' in next) {
    const { copy, tag } = next;
    const isLike = beforeTag === tag && copy.lines.length > 0 && isSame(copy.lines, diff);
    return online.made !== undefined && (afterTag === copy.tag || isLike) ? 'whole' : null;
  }
  if (online.made !== undefined) return null;
  const { steps, watched, diff: lines } = next.plan;
  const ours = rowsIn(watched);
  const theirs = rowsIn(online.watched);
  if (ours.size > 0 || theirs.size > 0) {
    // A shared row stops an accidental repeat. Only the whole batch can use up the earlier id.
    if (![...ours.keys()].some((key) => theirs.has(key))) return null;
    const same = ours.size === theirs.size && [...ours].every(([key, n]) => theirs.get(key) === n);
    return same ? 'whole' : 'overlap';
  }
  if (!steps.some((s) => s.step !== 'put')) return null;
  // Of one from before these were kept until somebody had looked only its lines are left.
  const same = online.steps === undefined ? isSame(lines, diff) : isSame(steps, online.steps);
  return same ? 'whole' : null;
}

/** Whether it matters how often this is done: only values that are set are the same the second time. */
export const countsEachTime = (next: { plan: OnlinePlan } | { copy: Changed }): boolean =>
  'copy' in next || rowsIn(next.plan.watched).size > 0 || next.plan.steps.some((s) => s.step !== 'put');

const SENT_BEFORE = 'an earlier edit of this file was to do the same';
const [NAMED, NOT_SENT] = [
  (id: string): string => `make this call again with again: "${id}"`,
  'Nothing was sent. Read the file again',
];
/** Why it does not go out a second time, for whoever has asked for it. `isLooked`: it was looked up for this very call. */
export function whyNotAgain({ id, found }: Pick<OpenEdit, 'id' | 'found'>, isLooked: boolean): string {
  if (found !== null)
    return `${SENT_BEFORE}. It was looked up, and ${
      found === 'whole' ? 'it is there' : 'only a part of it is there'
    }. ${NOT_SENT} and tell the owner. Only if they want it a second time, ${NAMED(id)}`;
  return isLooked
    ? `${SENT_BEFORE}, and nobody knows whether it did. It was looked up again, in vain, so nothing was sent. Tell the owner so. If they have looked and it is not there, write new rows with set into empty ones`
    : `${SENT_BEFORE}, and it is not known yet what came of it. ${NOT_SENT} in a while, and look whether it is there`;
}
/** Of an edit from before a restore nothing is left that says what it was to do. */
export const whyNotBlindly = (id: string): string =>
  `an edit of this file went out before the data was put back from a backup, and nobody knows what it did. It may have been the same. ${NOT_SENT} and look whether it is there. If it is not, or the owner wants it a second time, ${NAMED(id)}`;
