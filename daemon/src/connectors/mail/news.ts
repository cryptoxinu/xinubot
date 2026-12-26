import { createHash } from 'node:crypto';
import type { Head } from './types.ts';

// Which mail this is, and whether it is news. Nothing else decides it: a look, and the question right before the work, both
// ask here. What nobody can tell starts nothing, and the owner is told of it.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** So far the clock of a service may be off, either way, without anybody noticing it. */
export const NEAR_MS = 5000;
/** The coarsest of the services writes the time of a mail in whole seconds and cuts off the rest. */
export const PRECISION_MS = 1000;
/** Providers write the time of a mail a little before it can be found. */
export const SLACK_MS = 10 * MINUTE;
/** What was found so lately may be found again, as after a lost place or when it is moved. */
export const SEEN_MS = HOUR;
/** No clock is off by more. */
const MOST_OFF_MS = DAY;

/** Why nobody can tell. `time`: when it came. `alike`: whether it is another one. `moved`: whether it is still there. */
export type Why = 'time' | 'alike' | 'moved' | 'unread' | 'replacement';
export type Verdict =
  | { is: 'news' }
  /** It came before new mail started work here, or it lay in another folder and was moved here. */
  | { is: 'old' }
  /** The very one that was looked at before. */
  | { is: 'known' }
  /** The account sent it, or it lies in the bin by now. */
  | { is: 'none' }
  | { is: 'in_doubt'; why: Why };

/** What a look knows before it reads the mails that it has found. */
export interface Before {
  /** From when on a mail is news. */
  began: number;
  /** Nobody waited for what is older: it was moved here, or a list has given more than it was asked for. */
  from: number;
  now: number;
  /** Found in a list of what lies there, and not as something that came since a place: nothing but its time speaks for it. */
  isListed: boolean;
  /** The short names of what was looked at lately. */
  seen: ReadonlySet<string>;
}
type Mail = Pick<Head, 'date' | 'sent' | 'draft' | 'away' | 'sameAs' | 'alike'>;

/** What tells a mail where its id does not last. Null where the id does. */
export const markOf = (m: Pick<Head, 'sameAs' | 'alike'>): string | null => {
  const mark = m.sameAs ?? m.alike;
  return mark === undefined ? null : short(mark);
};
/** A short name for an id that can be long. It names nothing outside of one account. */
export const short = (id: string): string => createHash('sha256').update(id).digest('base64url').slice(0, 16);

/** The mails of one look in the order in which they came. */
export function judged<M extends Mail>(mails: readonly M[], before: Before): { m: M; verdict: Verdict }[] {
  const seen = new Set(before.seen);
  return mails.map((m) => {
    const verdict = verdictOn(m, before, seen);
    const mark = markOf(m);
    if (mark !== null && verdict.is !== 'none') seen.add(mark);
    return { m, verdict };
  });
}
function verdictOn(m: Mail, before: Before, seen: ReadonlySet<string>): Verdict {
  if (m.sent || m.draft || m.away) return { is: 'none' };
  if (m.date < before.from) return { is: 'old' };
  const byTime = timeSays(m.date, before);
  if (byTime === 'old') return { is: 'old' };
  // Moved here by the owner, or put back by an Undo: a server may give it a new id, and it is no new mail.
  if (m.sameAs !== undefined && seen.has(short(m.sameAs))) return { is: 'known' };
  if (m.alike !== undefined && seen.has(short(m.alike))) return { is: 'in_doubt', why: 'alike' };
  return byTime === 'news' ? { is: 'news' } : { is: 'in_doubt', why: 'time' };
}
/** On which side of the moment from which mail counts it came in, by two clocks that need not agree. */
function timeSays(date: number, { began, now, isListed }: Before): 'news' | 'old' | 'in_doubt' {
  // A mail from the future: the clock of its service is ahead of ours, and nobody knows how far.
  const ahead = date > now + NEAR_MS ? MOST_OFF_MS : NEAR_MS;
  if (date - ahead >= began) return 'news';
  // One that came since our place can bear the time at which it began to be delivered.
  const behind = isListed ? NEAR_MS : SLACK_MS;
  return date + PRECISION_MS + behind <= began ? 'old' : 'in_doubt';
}
/** From when on a list has to be asked for, so that nothing of which this says more than "old" is left out. */
export const listedFrom = ({
  began,
  at,
  isFirst,
}: {
  began: number;
  at: number;
  isFirst: boolean;
}): number =>
  isFirst ? began - NEAR_MS - PRECISION_MS : Math.max(at - SLACK_MS, began - NEAR_MS - PRECISION_MS);

/** What a look has read, by their short names, and until when each can be found again: later than its own time. */
export function namesOf(
  ids: readonly string[],
  all: readonly { m: Mail & Pick<Head, 'id'>; verdict: Verdict }[],
  at: number,
): [name: string, at: number][] {
  const dates = new Map(all.map(({ m }) => [m.id, m.date]));
  // One that lay in the bin was not told of, and its mark would hide the copy that the owner has kept.
  const marks = all.flatMap(({ m, verdict }): [string, number][] => {
    const mark = verdict.is === 'none' ? null : markOf(m);
    return mark === null ? [] : [[mark, Math.max(at, m.date)]];
  });
  return [...ids.map((id): [string, number] => [short(id), Math.max(at, dates.get(id) ?? 0)]), ...marks];
}
