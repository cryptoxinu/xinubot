import { createHash } from 'node:crypto';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { CalendarEvent, EventChanges } from './index.ts';
import { isSameTime, localIn } from './time.ts';

// Who stands behind an event that may start work: a run of ours, or somebody with an invitation.

export type Side = 'before' | 'after';
/** What is known of an event to find that out. `at`: the moment that counts, unless only its key is known. */
export type Behind = Pick<CalendarEvent, 'id' | 'accountId' | 'seriesId'> & {
  now?: Pick<CalendarEvent, 'start' | 'end' | 'startUtc' | 'endUtc'>;
};

/** Without the short name of its calendar in front. */
const own = (id: string): string => id.slice(9);

/**
 * The runs that put this event into the calendar, or moved it to where it is: what an automation has done itself does not
 * start it again and again. One that the owner has moved since is theirs.
 */
export function runsBehind(r: Reader, e: Behind, side: Side): string[] {
  const ids = [own(e.id), ...(e.seriesId === null ? [] : [e.seriesId])];
  const made = r
    .prepare(
      `SELECT run_id FROM actions WHERE tool = 'calendar' AND operation = 'create' AND receipt ->> '$.ref.account' = ?
         AND receipt ->> '$.ref.event' IN (SELECT value FROM json_each(?))`,
    )
    .all([e.accountId, JSON.stringify(ids.map((id) => `${e.id.slice(0, 9)}${id}`))]);
  const moved = r
    .prepare(
      `SELECT run_id, target FROM actions WHERE tool = 'calendar' AND operation = 'update' AND account = ?
         AND state IN ('dispatched', 'unconfirmed', 'confirmed')
         AND target ->> '$.eventId' IN (SELECT value FROM json_each(?))`,
    )
    .all([e.accountId, JSON.stringify(ids)])
    .filter((x) => {
      const aim = JSON.parse(String(x['target'])) as { eventId: string; after: EventChanges | null };
      return isWhereItIs(aim.after ?? {}, e, side, aim.eventId !== own(e.id));
    });
  return [
    ...new Set([...made, ...moved].flatMap((x) => (typeof x['run_id'] === 'string' ? x['run_id'] : []))),
  ];
}
/** `isSeries`: the change was one of the whole series, and the event is one of it. */
function isWhereItIs(after: EventChanges, { now }: Behind, side: Side, isSeries: boolean): boolean {
  const to = side === 'before' ? after.start : after.end;
  if (to === undefined) return isSeries && after.recurrence !== undefined;
  if (now === undefined) return true;
  if (!isSeries) return isSameTime(to, side === 'before' ? now.start : now.end);
  if (after.recurrence !== undefined || to.kind === 'all_day') return true;
  return localIn(side === 'before' ? now.startUtc : now.endUtc, to.timeZone).slice(11) === to.at.slice(11);
}

/**
 * Anybody can send an invitation, and each one that the owner has not answered would start work. So many a day may do that
 * over all automations: of one sender, and of all of them together.
 */
const OF_ONE_SENDER = 3;
const OF_ALL_SENDERS = 10;
const KEPT_MS = 2 * 24 * 60 * 60_000;
const digest = (...of: string[]): string =>
  createHash('sha256').update(JSON.stringify(of)).digest('hex').slice(0, 32);

/** The owner's own, and what they said yes or perhaps to, always may. Of all others nobody knows that they want them. */
export const isWanted = (e: Pick<CalendarEvent, 'isMine' | 'myResponse'>): boolean =>
  e.isMine || e.myResponse === 'accepted' || e.myResponse === 'tentative';
/**
 * Why this start is one too many today, or null, and then it is counted. In the transaction that starts it, so that two
 * automations never take the same last place. `start`: what is started by what; the same one counts once.
 */
export function countInvited(
  t: Tx,
  start: readonly string[],
  { sender, day, now }: { sender: string; day: string; now: number },
): 'too_many' | null {
  t.prepare('DELETE FROM invited_starts WHERE created_at < ?').run([now - KEPT_MS]);
  const [key, who] = [digest(...start), digest(sender.toLowerCase())];
  if (t.prepare('SELECT 1 AS n FROM invited_starts WHERE start = ?').get([key]) !== undefined) return null;
  const said = t
    .prepare('SELECT count(*) AS n, count(iif(sender = ?, 1, NULL)) AS own FROM invited_starts WHERE day = ?')
    .get([who, day]);
  if (Number(said?.['own']) >= OF_ONE_SENDER || Number(said?.['n']) >= OF_ALL_SENDERS) return 'too_many';
  t.prepare('INSERT INTO invited_starts (start, day, sender, created_at) VALUES (?, ?, ?, ?)').run([
    ...[key, day, who, now],
  ]);
  return null;
}
