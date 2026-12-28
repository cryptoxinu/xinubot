import type { EditRow, OnlineEdit } from '../journal.ts';
import type { Changed } from '../editor.ts';
import type { OnlinePlan, Watched } from './steps.ts';

/** What a look has found of an edit of which nobody knew. Null: nobody can say it. */
export type Found = 'whole' | 'part' | 'none' | null;

/** The new rows, by what was typed into them: where they come to stand can be another place by now. */
const rowsIn = (watched: readonly Watched[]): string[] =>
  watched.flatMap((w) =>
    w.is === 'rows' ? w.rows.filter((r) => r.length > 0).map((r) => JSON.stringify([w.sheetId, r])) : [],
  );
/**
 * Whether this would do once more what that edit was to do: put the same rows in, take out or move the same ones, or lay
 * the same copy beside the file. A value that is set twice is the same value, so it does not count.
 */
export function isOnceMore(
  next: { plan: OnlinePlan } | { copy: Changed; tag: string },
  {
    online,
    afterTag,
    beforeTag,
    diff,
  }: Pick<EditRow, 'afterTag' | 'beforeTag' | 'diff'> & { online: OnlineEdit },
): boolean {
  const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if ('copy' in next) {
    const { copy, tag } = next;
    const isLike = beforeTag === tag && copy.lines.length > 0 && isSame(copy.lines, diff);
    return online.made !== undefined && (afterTag === copy.tag || isLike);
  }
  if (online.made !== undefined) return false;
  const { steps, watched, diff: lines } = next.plan;
  const theirs = new Set(rowsIn(online.watched));
  return (
    rowsIn(watched).some((r) => theirs.has(r)) ||
    (steps.some((s) => s.step !== 'put') &&
      // Of one from before these were kept until somebody had looked only its lines are left.
      (online.steps === undefined ? isSame(lines, diff) : isSame(steps, online.steps)))
  );
}

const SENT_BEFORE = 'an earlier edit of this file was to do the same';
/** Why it does not go out a second time, for whoever has asked for it. */
export const whyNotAgain = (found: Exclude<Found, 'none'>): string =>
  found === null
    ? `${SENT_BEFORE}, and nobody knows whether it did. It was looked up again, in vain, so nothing was sent. Tell the owner so. If they have looked and it is not there, write new rows with set into empty ones`
    : `${SENT_BEFORE}. It was looked up now, and ${
        found === 'whole' ? 'it is there' : 'only a part of it is there'
      }. Nothing was sent. Read the file again and tell the owner. Only if they want it a second time, make this call again`;
