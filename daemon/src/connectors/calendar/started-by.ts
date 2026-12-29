import { createHmac } from 'node:crypto';
import { findRow, rootOf } from '../../connections/rows.ts';
import { type Reader, meta } from '../../engine/rows.ts';
import { handleOf } from '../../policy/case.ts';
import { isKnown } from '../../policy/correspondents.ts';
import type { Tx } from '../../store/index.ts';
import { numbersOf } from '../../tools/calendar/number.ts';
import { idOf, namesFor } from '../dav/calendar.ts';
import { idFrom } from './google.ts';
import { type CalendarEvent, type EventChanges, tagOf } from './index.ts';
import { isSameTime, localIn } from './time.ts';
import { type Vouches, standingOf } from './whose.ts';

// Who stands behind an event that may start work: a run of ours, or somebody with an invitation.

export type Side = 'before' | 'after';
/** What is known of an event to find that out. `now`: the moment that counts, unless only its key is known. */
export type Behind = Pick<CalendarEvent, 'id' | 'accountId' | 'seriesId'> &
  Partial<Pick<CalendarEvent, 'number' | 'ref'>> & {
    now?: Pick<CalendarEvent, 'start' | 'end' | 'startUtc' | 'endUtc'>;
  };

/** The short name of its calendar, and the id that the service gave. */
const calendarOf = (id: string): string => id.slice(0, 8);
const own = (id: string): string => id.slice(9);
/** The ids of the event itself and of the series that it is one of. */
const idsOf = (e: Behind): string[] => [own(e.id), ...(e.seriesId === null ? [] : [e.seriesId])];

/** What was done from here to the events of one account, by the event. */
interface Ours {
  binding: number | null;
  /** By the event, with its calendar, that the receipt of the action names. */
  made: Map<string, (string | null)[]>;
  /**
   * The same before there is a receipt, and where the answer was lost: by the number that went out with the action, in each
   * of the ways in which a service keeps it.
   */
  numbered: Map<string, (string | null)[]>;
  moved: Map<string, { run: string | null; aim: Aimed }[]>;
  /** The short names of the calendars, by binding and event. */
  answered: Map<string, string[]>;
}
const put = <T>(all: Map<string, T[]>, key: string, x: T): void => {
  const there = all.get(key);
  if (there === undefined) all.set(key, [x]);
  else there.push(x);
};
const runIn = (x: Record<string, unknown>): string | null =>
  typeof x['run_id'] === 'string' ? x['run_id'] : null;
/** Read once in each transaction, for a look can bring hundreds of events and the actions of all the years are many. */
const known = new WeakMap<Reader, Map<string, Ours>>();
function oursOf(r: Reader, accountId: string): Ours {
  const all = known.get(r) ?? new Map<string, Ours>();
  known.set(r, all);
  const there = all.get(accountId);
  if (there !== undefined) return there;
  const account = findRow(r, accountId);
  const binding = account === null ? null : rootOf(r, account).binding;
  const ours: Ours = { binding, made: new Map(), numbered: new Map(), moved: new Map(), answered: new Map() };
  if (binding === null) return ours;
  const from = (what: string): Record<string, unknown>[] => r.prepare(`SELECT ${what}`).all([accountId]);
  const owner = { id: accountId, binding };
  const current = (what: string): Record<string, unknown>[] =>
    r.prepare(`SELECT ${what} AND binding = ?2`).all([accountId, binding]);
  for (const x of current(
    `run_id, receipt ->> '$.ref.event' AS event FROM actions
       WHERE tool = 'calendar' AND operation = 'create' AND account = ?1 AND receipt ->> '$.ref.account' = ?1`,
  ))
    if (typeof x['event'] === 'string') put(ours.made, x['event'], runIn(x));
  for (const x of current(
    `run_id, ifnull(target ->> '$.mark', id) AS mark FROM actions
       WHERE tool = 'calendar' AND operation = 'create' AND account = ?1 AND dispatched_at IS NOT NULL
       AND receipt ->> '$.ref.event' IS NULL`,
  ))
    for (const name of new Set(numbersOf(r, owner, String(x['mark'])).flatMap(namesOf)))
      put(ours.numbered, name, runIn(x));
  for (const x of current(
    `run_id, target FROM actions WHERE tool = 'calendar' AND operation = 'update' AND account = ?1
       AND state IN ('dispatched', 'unconfirmed', 'confirmed')`,
  )) {
    const aim = JSON.parse(String(x['target'])) as Partial<Aimed>;
    // What was purged has no more in it than that.
    if (aim.eventId === undefined || aim.calendarId === undefined) continue;
    const { eventId, calendarId, after = null } = aim;
    put(ours.moved, eventId, { run: runIn(x), aim: { eventId, calendarId, after } });
  }
  for (const x of from(
    `binding, target ->> '$.eventId' AS event, target ->> '$.calendarId' AS calendar FROM actions
       WHERE tool = 'calendar' AND operation = 'respond' AND account = ? AND state = 'confirmed'`,
  ))
    put(ours.answered, `${String(x['binding'])}:${String(x['event'])}`, tagOf(String(x['calendar'])));
  all.set(accountId, ours);
  return ours;
}
/** The runs whose actions made this event, or null for one of the owner's own. */
function madeBy(r: Reader, e: Behind): (string | null)[] {
  const { made, numbered } = oursOf(r, e.accountId);
  const names = new Set([...idsOf(e), e.number, e.ref].filter((x) => x !== undefined));
  return [
    ...idsOf(e).flatMap((id) => made.get(`${calendarOf(e.id)}.${id}`) ?? []),
    ...[...names].flatMap((name) => numbered.get(name) ?? []),
  ];
}
/** What each service makes of a number of ours: the id at Google, the file and what stands in it at a DAV server. */
function namesOf(number: string): string[] {
  const files = namesFor(number).flatMap((file) => [idOf(file), file.replace(/\.ics$/, '')]);
  return [idFrom(number), ...files, number];
}

/**
 * The runs that put this event into the calendar, or moved it to where it is: what an automation has done itself does not
 * start it again and again. One that the owner has moved since is theirs.
 */
export function runsBehind(r: Reader, e: Behind, side: Side): string[] {
  const { moved } = oursOf(r, e.accountId);
  const by = idsOf(e)
    .flatMap((id) => moved.get(id) ?? [])
    // Two calendars of a server can each have a file of the same name.
    .filter(({ aim }) => tagOf(aim.calendarId) === calendarOf(e.id))
    .filter(({ aim }) => isWhereItIs(aim.after ?? {}, e, side, aim.eventId !== own(e.id)))
    .map(({ run }) => run);
  return [...new Set([...madeBy(r, e), ...by].flatMap((run) => run ?? []))];
}
interface Aimed {
  calendarId: string;
  eventId: string;
  after: EventChanges | null;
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

// -- What others may start

/**
 * Anybody can send an invitation, and each one that the owner has not answered would start work. So many a day may do that
 * in one space, over all automations: of one sender, and of all of them together.
 */
const OF_ONE_SENDER = 3;
const OF_ALL_SENDERS = 10;
/** So often a day one automation starts by one event of somebody else, who can move it as often as they like. */
const OF_ONE_EVENT = 3;
const DAY_MS = 24 * 60 * 60_000;
const KEPT_MS = 2 * DAY_MS;
/** Longer than from one of a monthly series to the next. */
const OPEN_KEPT_MS = 40 * DAY_MS;

const digest = (r: Reader, ...of: string[]): string =>
  createHmac('sha256', meta(r, 'digest_key') ?? '')
    .update(JSON.stringify(of))
    .digest('hex')
    .slice(0, 32);
/** One name for all of a series, for a series is accepted, and moved, as one. */
const nameOf = (r: Reader, e: Behind): string =>
  digest(r, 'event', e.accountId, calendarOf(e.id), e.seriesId ?? own(e.id));

// A look may finish after another sign-in. Keep the binding of the look, even across batches.
const invitationOf = (r: Reader, e: CalendarEvent, binding: number): string =>
  digest(r, 'invitation', String(binding), nameOf(r, e));

/** Keeps in mind which invitations nobody has answered yet. */
export function noteOpen(t: Tx, events: readonly CalendarEvent[], now: number, binding: number): void {
  const put = t.prepare(
    `INSERT INTO open_invitations (event, account_id, seen_at, created_at) VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT (event) DO UPDATE SET seen_at = ?3 WHERE seen_at < ?4`,
  );
  for (const e of events) put.run([invitationOf(t, e, binding), e.accountId, now, now - DAY_MS]);
}
/** Whether it waits for an answer: one that says it is the owner's, or that they said yes, does not. */
export const isOpen = (e: CalendarEvent): boolean =>
  !e.isMine && (e.myResponse === undefined || e.myResponse === 'none');

/** Whether the owner has said yes to it, by more than what the event says of itself. */
function isAnswered(r: Reader, e: CalendarEvent, by: Vouches, space: string): boolean {
  const { binding, answered } = oursOf(r, e.accountId);
  if (binding === null) return false;
  const open = r
    .prepare('SELECT 1 AS n FROM open_invitations WHERE event = ?')
    .get([invitationOf(r, e, binding)]);
  if (open !== undefined) return true;
  // It went out through here.
  if (idsOf(e).some((id) => answered.get(`${binding}:${id}`)?.includes(calendarOf(e.id)) === true))
    return true;
  // Somebody to whom the owner writes is no stranger, where the service itself says that it was them.
  const { organiser } = e;
  if (!by.caller || organiser === undefined) return false;
  const accounts = r.prepare('SELECT id FROM accounts WHERE space = ?').all([space]);
  return accounts.some((a) => isKnown(r, String(a['id']), organiser));
}

/** What is started by what: the same one counts once. */
export interface Start {
  bot: string;
  slug: string;
  member: number;
  space: string;
  key: string;
  side: Side;
}
/**
 * Why this start is one too many today, or null, and then it is counted. In the transaction that starts it, so that two
 * automations never take the same last place. The owner's own events always may.
 */
export function countStart(
  t: Tx,
  e: CalendarEvent,
  { bot, slug, member, space, key }: Start,
  { by, day, now }: { by: Vouches; day: string; now: number },
): 'too_many' | null {
  const standing = standingOf(e, by);
  if (standing === 'own' || madeBy(t, e).length > 0) return null;
  const { binding } = oursOf(t, e.accountId);
  const isYes = standing === 'answered' || (standing === 'says_answered' && isAnswered(t, e, by, space));
  // The watcher adds the member to the key after this check. A retry belongs to that member alone.
  const parts = ['start', bot, slug, String(member), key];
  const start = digest(t, ...parts, space, String(binding));
  // Starts kept without a binding can be attributed only while the first identity is still in place.
  const earlier = binding === 1 ? [digest(t, ...parts, space), digest(t, ...parts)] : [];
  const seen = t
    .prepare(
      'SELECT 1 AS n FROM invited_starts WHERE start IN (SELECT value FROM json_each(?)) AND space = ?',
    )
    .get([JSON.stringify([start, ...earlier]), space]);
  if (seen !== undefined) return null;
  const name = nameOf(t, e);
  const event = digest(t, name, bot, slug, String(binding));
  const events = [event];
  if (binding === 1) {
    events.push(digest(t, name, bot, slug));
    // Earlier starts named the side and one of up to five members, even if the group has since changed.
    for (const i of ['0', '1', '2', '3', '4'])
      events.push(digest(t, name, bot, slug, i, 'before'), digest(t, name, bot, slug, i, 'after'));
  }
  // One that says it is the owner's names no sender, so it is one of all of them and of nobody.
  const sender = standing === 'says_own' ? null : digest(t, 'sender', handleOf(e.organiser ?? ''));
  // Migration 75 cannot assign old starts to a space or sender. Each uses one place for all of them.
  const said = t
    .prepare(
      `SELECT count(*) FILTER (WHERE event IN (SELECT value FROM json_each(?))) AS same,
         count(*) FILTER (WHERE is_open = 1) AS n,
         count(*) FILTER (WHERE is_open = 1 AND (sender = ? OR account_id = '')) AS own
       FROM invited_starts WHERE day = ? AND (space = ? OR account_id = '')`,
    )
    .get([JSON.stringify(events), sender, day, space]);
  const has = (what: string): number => Number(said?.[what]);
  if (has('same') >= OF_ONE_EVENT) return 'too_many';
  if (!isYes && (has('own') >= OF_ONE_SENDER || has('n') >= OF_ALL_SENDERS)) return 'too_many';
  t.prepare(
    `INSERT INTO invited_starts (start, account_id, space, event, sender, is_open, day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([start, e.accountId, space, event, sender, isYes ? 0 : 1, day, now]);
  return null;
}
/** What no day asks about any more. */
export function dropStarts(t: Tx, now: number): void {
  t.prepare('DELETE FROM invited_starts WHERE created_at < ?').run([now - KEPT_MS]);
  t.prepare('DELETE FROM open_invitations WHERE seen_at < ?').run([now - OPEN_KEPT_MS]);
}
