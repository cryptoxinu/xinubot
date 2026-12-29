import {
  type Audience,
  audienceOfThreads,
  isSameAudience,
  mayHear,
} from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { type Stored, type Version, findVersion } from './rows.ts';

/*
 * Whom a system may be told of: those who read the talk that made it. One that a private talk has made, or has changed, is
 * there for the device of that talk alone. For everybody else it does not exist.
 */

const talksOf = (r: Reader, s: Stored): (string | null)[] => [
  s.threadId,
  findVersion(r, s, s.digest)?.threadId ?? null,
];
export const audienceOf = (r: Reader, s: Stored): Audience => audienceOfThreads(r, talksOf(r, s));
export const isShared = (r: Reader, s: Stored): boolean => audienceOf(r, s) === 'space';
/** The talk of one that is private. Null: it is shared, or nobody can say any more whose it is. */
export function privateTalkOf(r: Reader, s: Stored): string | null {
  const its = audienceOf(r, s);
  if (typeof its !== 'object') return null;
  return talksOf(r, s).find((id) => id !== null && isSameAudience(audienceOfThreads(r, [id]), its)) ?? null;
}

export const isHeard = (r: Reader, there: Audience, s: Stored): boolean => mayHear(there, audienceOf(r, s));
export const isVersionHeard = (r: Reader, there: Audience, v: Pick<Version, 'threadId'>): boolean =>
  mayHear(there, audienceOfThreads(r, [v.threadId]));
