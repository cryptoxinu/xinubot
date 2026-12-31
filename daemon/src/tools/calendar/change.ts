import type { JsonObject, Subject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { descriptorNamed } from '../../connections/registry.ts';
import { stateOf } from '../../connections/rows.ts';
import {
  type CalendarBackend,
  type CalendarEvent,
  type CalendarInfo,
  type EventChanges,
  type EventDraft,
  type EventTime,
  type Found,
  type Response,
  type Seen,
  configOf,
  eventId as idOf,
  ownId,
} from '../../connectors/calendar/index.ts';
import { lasting } from '../../connectors/calendar/clock.ts';
import { countOf, movedRule, parseRule, ruleText } from '../../connectors/calendar/recurrence.ts';
import {
  checkedTime,
  dayAfter,
  isSameClock,
  isSameTime,
  timedAt,
  utcOf,
} from '../../connectors/calendar/time.ts';
import { ChangedMeanwhile } from '../../connectors/shared/api-writer.ts';
import { parseHandle } from '../../connectors/shared/handles.ts';
import { RESET_HIDDEN, SIGN_IN_HIDDEN } from '../../connectors/shared/mask.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { handleOf } from '../../policy/case.ts';
import { retiredAmong, writtenLately } from '../../memory/people.ts';
import { isKnown } from '../../policy/correspondents.ts';
import { ownerWords } from '../../voices/relations.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { ActionFacts, ToolContext } from '../types.ts';
import type { CalendarToolParts } from './read.ts';
import { cardText } from './card.ts';
import { type Try, anotherOf, isOpen, kindOf, nextNumber, numberNow, triesOf } from './number.ts';

/** More events than this at once go only with a signature on just that, as with files (rule 9). */
export const MOST_AT_ONCE = 20;
const HOUR_MS = 60 * 60_000;
/**
 * So long after a change went out without an answer the owner is told that it still cannot be confirmed. That is no proof
 * of anything: a service can show it after that too, and time alone never makes it "not done" (R-633, point 1).
 */
export const LATE_MS = 10 * 60_000;
/** The clocks of the service and of this machine are not the same. */
export const APART_MS = 15 * 60_000;
/** Check the latest numbers and the latest confirmed ones, besides any still awaiting an answer. */
const MOST_NUMBERS = 5;
const recentNumbers = (tries: Try[]): string[] =>
  [...new Set(tries.map((x) => x.mark))].slice(0, MOST_NUMBERS);

export type Scope = 'this' | 'all';
/** A time as a model writes it. Without a zone it is on the clock of the owner. */
interface TimeArg {
  kind?: 'timed' | 'all_day';
  at?: string;
  timeZone?: string;
  date?: string;
}
interface Fields {
  title?: string;
  start?: TimeArg;
  end?: TimeArg;
  location?: string;
  notes?: string;
  attendees?: string[];
  recurrence?: string;
}
export type CreateArgs = Fields & { account?: string; calendarId?: string; another?: boolean };
export interface UpdateArgs {
  account: string;
  eventId: string;
  version: string;
  scope?: Scope | 'following';
  changes: Fields;
}
export type DeleteArgs = Omit<UpdateArgs, 'changes'>;
export interface RespondArgs {
  account: string;
  eventId: string;
  scope?: Scope | 'following';
  response: Response;
  comment?: string;
}

/** Somebody who hears of it. `account`: the one from which the owner has written to them, else that of the calendar. */
export interface Told extends JsonObject {
  account: string;
  handle: string;
  isNew: boolean;
}
/** Who sees the calendar beside the owner, in the words of the policy. */
export interface AimSeen extends JsonObject {
  audience: StoreAccess['access'];
  readers: string[];
}
const ACCESS = { own: 'only_owner', others: 'shared', unknown: 'unknown' } as const;
const AUDIENCE = { only_owner: 'own', shared: 'others', unknown: 'unknown' } as const;
export const aimSeen = ({ audience, readers }: Seen): AimSeen => ({ audience: ACCESS[audience], readers });
/** As the connector asks for it, right before it writes. */
export const seenIn = ({ audience, readers }: AimSeen): Seen => ({ audience: AUDIENCE[audience], readers });

/** What of an event whoever is added gets, and no card can show. */
export type Unseen = 'title' | 'location' | 'notes' | 'files';
/** What is done, as the owner allows it. It is signed, and carried out from this alone. */
export interface Aim {
  act: 'create' | 'update' | 'delete' | 'respond';
  account: string;
  calendarId: string;
  calendar: string;
  /** Of the service. Null for one that is still to be made. */
  eventId: string | null;
  version: string | null;
  /** The number that it keeps in another calendar, where its id does not. */
  ref?: string;
  title: string;
  scope: Scope | null;
  /** The fields that change, as they are and as they will be. Of a deleted one the whole of it. */
  before: EventChanges | null;
  after: EventChanges | null;
  response?: Response;
  comment?: string;
  /** Everybody else who is invited before or after it. */
  attendees: string[];
  /** The service does not say who else is invited. */
  hidesPeople: boolean;
  told: Told[];
  /** Rooms and things that are booked with it. Whoever keeps them hears of it. */
  rooms: string[];
  seen: AimSeen | null;
  /** Of an event to which somebody is added: the whole of it as they get it. */
  asInvited: (EventChanges & { isOnline?: true }) | null;
  /** What is in that and stands on no card. */
  hidden: Unseen[];
  /** How many events are changed or made, counted no further than one more than go without a signature. */
  ahead: number;
  /** It can be put back as it was. */
  comesBack: boolean;
  /** It can, and nobody else sees or hears of that. */
  canUndo: boolean;
  /** The number of a new event at its service, which comes from what it is: two tries at the same never make two of it. */
  mark?: string;
  /** The owner wants one more, and nobody knows yet whether the first one is there. */
  beside?: 'unsure';
}

export const SPACE_OF_TEXT = { title: 500, location: 500, notes: 8000 } as const;

// -- Which account

/** The one that is named, or the only one there is. */
export function accountFor(p: CalendarToolParts, r: Reader, space: string, id: string | undefined): Account {
  if (id !== undefined) return p.calendar.row(r, id, space);
  const all = p.calendar.accounts(space);
  const [only] = all;
  if (only !== undefined && all.length === 1) return only;
  const names = all.map((a) => `${a.id} (${descriptorNamed(stateOf(a).service)?.name ?? 'a calendar'})`);
  throw new XinuError('invalid_argument', `say in which account: ${names.join(', ')}`, { field: 'account' });
}
/** Whoever is invited by this and was not before. */
export function invitedAnew({ before, after }: Aim): string[] {
  const there = new Set((before?.attendees ?? []).map(handleOf));
  return (after?.attendees ?? []).filter((h) => !there.has(handleOf(h)));
}
/** Whether the owner has allowed this account to be changed. A server with a password of its own knows no less than all. */
export const mayWrite = (a: Account): boolean =>
  configOf(a).backend === 'dav' || stateOf(a).use === 'read_write';

// -- What is meant

interface Meant {
  time: EventTime;
  /** The clocks go back then, and this time comes twice. */
  twice: boolean;
}
/** `own`: the zone in which the event is kept, when the model names none. */
function timeOf(t: TimeArg, field: string, owners: string, own = owners): Meant {
  if (t.kind === 'all_day' || (t.kind === undefined && t.at === undefined && t.date !== undefined))
    return checkedTime({ kind: 'all_day', date: t.date ?? '' }, field);
  const { time, twice } = checkedTime(
    { kind: 'timed', at: t.at ?? '', timeZone: t.timeZone ?? owners },
    field,
  );
  if (t.timeZone !== undefined || time.kind !== 'timed' || own === time.timeZone) return { time, twice };
  // "At three" is said on the clock of the owner. A series goes on in its own zone, or it would shift with the clocks.
  return {
    time: timedAt(utcOf(time, owners), own),
    twice,
  };
}
const zoneOf = (t: EventTime): string | undefined => (t.kind === 'timed' ? t.timeZone : undefined);
function checkOrder(start: EventTime, end: EventTime, owners: string): void {
  if (start.kind !== end.kind)
    throw new XinuError('invalid_argument', 'start and end are both a time or both a day', { field: 'end' });
  if (utcOf(end, owners) <= utcOf(start, owners))
    throw new XinuError(
      'invalid_argument',
      'the end is not after the start; of whole days it is the day after',
      {
        field: 'end',
      },
    );
}
/** An hour, or the one day. */
const usualEnd = (start: EventTime): EventTime =>
  start.kind === 'all_day'
    ? { kind: 'all_day', date: dayAfter(start.date) }
    : timedAt(utcOf(start, start.timeZone) + HOUR_MS, start.timeZone);

/**
 * Addresses, in the one form in which they are compared. A person of this space stands for the address they have. `there`:
 * who is in the event already, and stays in it with whatever address they were invited by.
 */
function peopleOf(
  p: CalendarToolParts,
  { space, clock, runId }: Pick<ToolContext, 'space' | 'clock' | 'runId'>,
  given: readonly string[],
  { own, there = [] }: { own: string; there?: readonly string[] },
): string[] {
  const all = given.map((x) => {
    if (x.includes('@')) {
      const h = parseHandle('email', x);
      if (h === null)
        throw new XinuError('invalid_argument', 'one of these is no mail address', { field: 'attendees' });
      return h.value;
    }
    const { id, addresses } = p.addressesOf(space, x);
    // Of several the one that the owner writes to these days. With two of those, or none, the owner says which.
    const [picked, other] =
      addresses.length === 1
        ? addresses
        : p.store().readTx((r) => {
            const late = new Set(writtenLately(r, space, clock.now()));
            return addresses.filter((h) => late.has(handleOf(h)));
          });
    if (picked === undefined || other !== undefined)
      throw new XinuError(
        'invalid_argument',
        `"${x}" has more than one address: contacts.get with ${id} lists them. Ask the owner which, and name that address`,
        { field: 'attendees' },
      );
    return handleOf(picked);
  });
  const invited = new Set(there.map(handleOf));
  const fresh = all.filter((h) => !invited.has(h));
  const [left] = p.store().readTx((r) => retiredAmong(r, space, fresh, ownerWords(r, runId)));
  // The id alone, as with a name: the address comes with the labels that it has.
  if (left !== undefined)
    throw new XinuError(
      'invalid_argument',
      `one of these addresses is no longer in the address book. Look at ${left.entityId} with contacts.get and ask the ` +
        'owner which address to use. The old one is used only when the owner writes it themself',
      { field: 'attendees' },
    );
  return [...new Set(all)].filter((h) => h !== handleOf(own));
}
/** Whom the owner has written to before is known by the account from which they were written to. */
function toldOf(r: Reader, a: Account, handles: readonly string[]): Told[] {
  const accounts = r.prepare('SELECT id FROM accounts WHERE space = ? ORDER BY id').all([a.space]);
  return [...new Set(handles.map(handleOf))].sort().map((handle) => {
    const by = accounts.map((x) => String(x['id'])).find((id) => isKnown(r, id, handle));
    return { account: by ?? a.id, handle, isNew: by === undefined };
  });
}

const draftOf = (e: CalendarEvent): EventDraft => ({
  ...{ title: e.title, start: e.start, end: e.end, attendees: othersIn(e) },
  ...(e.location === undefined ? {} : { location: e.location }),
  ...(e.notes === undefined ? {} : { notes: e.notes }),
  ...(e.recurrence === undefined ? {} : { recurrence: e.recurrence }),
});
/** What of an event a change writes over and nobody here could bring back. A time is written anew with every change of it. */
const losesMore = (e: CalendarEvent, d: EventChanges): boolean =>
  (e.richer ?? []).some((k) => d[k] !== undefined && (k === 'start' || k === 'end' || d[k] !== (e[k] ?? '')));
/** Where its whole days begin, for whoever puts them back. */
const daysIn = (e: CalendarEvent): Pick<EventDraft, 'days'> =>
  e.start.kind === 'all_day' && e.days !== undefined ? { days: e.days } : {};
const othersIn = (e: CalendarEvent): string[] =>
  e.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
/** Others are invited, or may be. */
const isMeeting = (e: CalendarEvent): boolean => e.attendees.length > 0 || !e.attendeesKnown;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const atOf = (e: CalendarEvent): Pick<Aim, 'eventId' | 'version' | 'ref'> => ({
  ...{ eventId: ownId(e), version: e.version },
  ...(e.ref === undefined ? {} : { ref: e.ref }),
});

// -- What it would do

interface Look {
  b: CalendarBackend;
  found: Found;
  /** The event that is written to: this one, or the one that the series is made of. */
  aimed: CalendarEvent;
  scope: Scope;
  own: string;
  ahead: number;
  seen: AimSeen;
}

/** A text of the event that goes, with none in its place. */
const empties = ({ before, after }: Aim): boolean =>
  (['title', 'location', 'notes'] as const).some(
    (k) => after?.[k]?.trim() === '' && (before?.[k] ?? '').trim() !== '',
  );

export interface Planned {
  aim: Aim;
  facts: ActionFacts;
}

/** Reads what is there and says what would be done, before anybody is asked. It changes nothing. */
export class Planner {
  readonly #p: CalendarToolParts;

  constructor(p: CalendarToolParts) {
    this.#p = p;
  }

  async facts(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts> {
    const { store } = this.#p;
    const { account } = args as { account?: string };
    const a = store().readTx((r) => accountFor(this.#p, r, ctx.space, account));
    const aim = await this.#aimOf(op, args, a, ctx);
    const isOwn =
      aim.told.length === 0 && aim.rooms.length === 0 && !aim.hidesPeople && aim.act !== 'respond';
    const target = aim as unknown as JsonObject;
    const isNew = new Set(invitedAnew(aim).map(handleOf));
    const endsAt = this.#endOf(aim);
    return {
      ...{ subject: subjectsOf(target)[0] ?? null, account: a.id, machine: 'host', target },
      risks: this.#isForGood(aim, a) ? ['permanent_delete'] : [],
      reach: isOwn ? 'own' : 'others',
      deletes: aim.act === 'delete' || (aim.act === 'update' && empties(aim)),
      keepsEarlier: isOwn && aim.canUndo,
      ...(endsAt === null ? {} : { endsAt }),
      ...(aim.told.length === 0
        ? {}
        : {
            recipients: aim.told.map(({ account: by, handle }) => ({ account: by, handle })),
            threadPeople: aim.told.flatMap(({ handle }) => (isNew.has(handleOf(handle)) ? [] : [handle])),
          }),
      payload: new TextEncoder().encode(cardText(aim, a.label, this.#p.calendar.zone())),
    };
  }

  /** Of a single event that is made, moved or answered. A series has times to come. */
  #endOf({ act, before, after }: Aim): number | null {
    const end = after?.end ?? before?.end;
    const repeats = (after?.recurrence ?? before?.recurrence ?? '') !== '';
    return act === 'delete' || end === undefined || repeats ? null : utcOf(end, this.#p.calendar.zone());
  }

  #isForGood(aim: Aim, a: Account): boolean {
    return aim.act === 'delete' && !this.#p.calendar.backend(a).keepsDeleted;
  }

  #aimOf(op: string, args: unknown, a: Account, ctx: ToolContext): Promise<Aim> {
    if (op === 'create') return this.#create(args as CreateArgs, a, ctx);
    if (op === 'update') return this.#update(args as UpdateArgs, a, ctx);
    if (op === 'delete') return this.#delete(args as DeleteArgs, a, ctx);
    return this.#respond(args as RespondArgs, a, ctx);
  }

  async #create(args: CreateArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { calendar } = this.#p;
    const owners = calendar.zone();
    if (args.start === undefined || args.title === undefined)
      throw new XinuError('invalid_argument', 'an event has a title and a start');
    const start = timeOf(args.start, 'start', owners).time;
    const end = args.end === undefined ? usualEnd(start) : timeOf(args.end, 'end', owners).time;
    checkOrder(start, end, owners);
    const { place, own, seen } = await calendar.at(
      a,
      async (b, c) => {
        const place = await calendar.placeIn(a, b, c, args.calendarId);
        const own = args.attendees === undefined ? '' : await b.me(c);
        return { place, own, seen: aimSeen(await b.audience(c, place)) };
      },
      { signal: ctx.signal, binding: a.binding },
    );
    const attendees = peopleOf(this.#p, ctx, args.attendees ?? [], { own });
    const after: EventDraft = {
      ...{ title: args.title.trim(), start, end, attendees },
      ...(args.location === undefined ? {} : { location: args.location }),
      ...(args.notes === undefined ? {} : { notes: args.notes }),
      ...(args.recurrence === undefined ? {} : { recurrence: ruleText(parseRule(args.recurrence)) }),
    };
    calendar.backend(a).check(after, null, start);
    return {
      ...this.#place(a, place),
      ...{ act: 'create', eventId: null, version: null, title: after.title, scope: null },
      ...{ before: null, after, attendees, hidesPeople: false, told: this.#told(a, attendees) },
      ...{ rooms: [], seen, asInvited: null, hidden: [], ahead: timesOf(after), comesBack: true },
      canUndo: attendees.length === 0 && seen.audience === 'only_owner',
      ...(await this.#number(a, place.id, after, { ...ctx, isAnother: args.another === true })),
    };
  }
  /**
   * The number under which it is made. The same event asked for once more keeps it, and what the first try has made is
   * looked for before that: one that is there is no reason to make a second, unless the owner has said so.
   */
  async #number(
    a: Account,
    calendarId: string,
    after: EventDraft,
    o: Pick<ToolContext, 'signal' | 'runId'> & { isAnother: boolean },
  ): Promise<Pick<Aim, 'mark' | 'beside'>> {
    const { calendar, store } = this.#p;
    const kind = kindOf(a.id, calendarId, after, calendar.zone());
    const tries = store().readTx((r) => triesOf(r, a, kind));
    if (o.isAnother) return { mark: anotherOf(kind), ...(tries.some(isOpen) ? { beside: 'unsure' } : {}) };
    const recent = recentNumbers(tries);
    const confirmed = recentNumbers(tries.filter((x) => x.state === 'confirmed'));
    const pending = tries.filter(isOpen).map((x) => x.mark);
    const free: string[] = [];
    const { numbersPerPlace = false } = calendar.backend(a);
    for (const mark of new Set([...recent, ...confirmed, ...pending])) {
      const sent = tries.filter((x) => x.mark === mark);
      const open = sent.filter(isOpen);
      const key = store().readTx((r) => numberNow(r, a, mark));
      const since = Math.min(...sent.map((x) => x.at)) - APART_MS;
      const found = await calendar.made(a, calendarId, after, key, since, {
        signal: o.signal,
        binding: a.binding,
      });
      // Whoever still waits to hear what became of the first one hears it now.
      if (found.is === 'there' || found.is === 'gone') for (const { id } of open) await this.#p.lookAgain(id);
      if (found.is === 'there') {
        // Somebody has made something else of it since, so this is one more event, with a number of its own.
        if (open.length === 0 && !calendar.isAs(found.event, after)) continue;
        throw new XinuError(
          'conflict',
          'this very event was made from here before and is in the calendar, so nothing was made. Tell the owner that it is there. Only if they want one more beside it: the same call with `another`',
          { event: idOf(found.calendar.id, found.event.id) },
        );
      }
      // One of which nobody knows anything yet comes first: it may still turn up.
      if (open.length > 0) {
        // Where the service takes a number once in each calendar, it may miss one that lies out of sight.
        const isMissed = numbersPerPlace && (found.is === 'unreadable' || found.unsearched.length > 0);
        return { mark, ...(isMissed ? { beside: 'unsure' } : {}) };
      }
      free.push(mark);
    }
    return { mark: free[0] ?? (recent[0] === undefined ? kind : nextNumber(recent[0])) };
  }

  async #update(args: UpdateArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { calendar } = this.#p;
    const owners = calendar.zone();
    const { b, found, aimed, scope, own, ahead, seen } = await this.#look(args, a, ctx);
    const { event } = found;
    this.#mayTouch(found, 'change');
    if (!event.isMine && isMeeting(aimed))
      throw new XinuError(
        'unsupported',
        'somebody else called this meeting and only they can change it. The owner can answer it',
      );
    const c = args.changes;
    const wanted: EventChanges = {
      ...(c.title === undefined ? {} : { title: c.title.trim() }),
      ...(c.location === undefined ? {} : { location: c.location }),
      ...(c.notes === undefined ? {} : { notes: c.notes }),
      ...(c.attendees === undefined
        ? {}
        : { attendees: peopleOf(this.#p, ctx, c.attendees, { own, there: othersIn(aimed) }) }),
      ...this.#times(c, event, aimed, owners),
      ...(c.recurrence === undefined
        ? {}
        : { recurrence: c.recurrence === '' ? '' : ruleText(parseRule(c.recurrence)) }),
    };
    if (c.recurrence !== undefined && scope === 'this' && event.seriesId !== null)
      throw new XinuError('invalid_argument', 'how a series repeats changes for all of it: scope "all"', {
        field: 'scope',
      });
    const now = draftOf(aimed);
    // Of a series the first one alone says little: in another zone all the others may lie an hour beside it.
    const isSeries =
      (wanted.recurrence ?? aimed.recurrence ?? '') !== '' ||
      (scope === 'all' && ownId(aimed) === aimed.seriesId);
    const isSameMoment = isSeries ? isSameClock : isSameTime;
    const isSame = (k: keyof EventDraft): boolean =>
      k === 'attendees' && wanted.attendees !== undefined
        ? same([...wanted.attendees].sort(), now.attendees.map(handleOf).sort())
        : (k === 'start' || k === 'end') && wanted[k] !== undefined
          ? isSameMoment(wanted[k], now[k])
          : same(wanted[k] ?? '', now[k] ?? '');
    const changed = (Object.keys(wanted) as (keyof EventDraft)[]).filter((k) => !isSame(k));
    if (changed.length === 0) throw new XinuError('invalid_argument', 'the event is like that already');
    if (changed.includes('attendees') && !aimed.attendeesKnown)
      throw new XinuError(
        'unsupported',
        'the service does not say who is invited, so that list stays as it is',
      );
    // The two times are said together, so that both are seen before and after.
    const keys = changed.some((k) => k === 'start' || k === 'end')
      ? [...new Set([...changed, 'start' as const, 'end' as const])]
      : changed;
    const pick = (d: EventChanges, none: '' | undefined): EventChanges =>
      Object.fromEntries(
        keys.flatMap((k) => (d[k] === undefined && none === undefined ? [] : [[k, d[k] ?? none]])),
      );
    const after = pick({ start: aimed.start, end: aimed.end, ...wanted }, undefined);
    const hidden = aimed.hidden.filter((k) => changed.includes(k));
    if (hidden.some((k) => [RESET_HIDDEN, SIGN_IN_HIDDEN].some((mark) => after[k]?.includes(mark) === true)))
      throw new XinuError(
        'unsupported',
        'a link in this text is hidden from bots and would be lost, so it stays',
      );
    b.check(after, aimed, after.start ?? aimed.start);
    const people = [...now.attendees, ...(after.attendees ?? [])];
    const invited = new Set(now.attendees.map(handleOf));
    const isAdded = (after.attendees ?? []).some((x) => !invited.has(handleOf(x)));
    const comesBack =
      hidden.length === 0 && !(event.seriesId !== null && scope === 'all') && !losesMore(aimed, after);
    // Whoever is added gets all of it, and not only what changes.
    const asInvited = { ...now, ...after, ...(aimed.isOnline === true ? { isOnline: true as const } : {}) };
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'update', ...atOf(aimed), title: aimed.title },
      ...{ scope: event.seriesId === null ? null : scope, after },
      before: { ...pick(now, ''), ...(keys.includes('start') ? daysIn(aimed) : {}) },
      ...{ attendees: [...new Set(people.map(handleOf))], hidesPeople: !aimed.attendeesKnown },
      ...{ told: this.#told(a, people), rooms: aimed.rooms, seen, comesBack },
      asInvited: isAdded ? asInvited : null,
      hidden: isAdded
        ? [
            ...aimed.hidden.filter((k) => !changed.includes(k)),
            ...(aimed.holdsFiles ? (['files'] as const) : []),
          ]
        : [],
      ahead: Math.max(ahead, after.recurrence === undefined ? 0 : timesOf({ ...now, ...after })),
      canUndo: comesBack && isOnlyOwners(people, aimed, seen),
    };
  }
  /** "Move it to three" says only when it begins: it lasts as long as before. */
  #times(c: Fields, event: CalendarEvent, aimed: CalendarEvent, owners: string): EventChanges {
    if (c.start === undefined && c.end === undefined) return {};
    const own = zoneOf(event.start);
    const start = c.start === undefined ? event.start : timeOf(c.start, 'start', owners, own).time;
    const end =
      c.end !== undefined
        ? timeOf(c.end, 'end', owners, zoneOf(event.end) ?? own).time
        : start.kind === event.start.kind
          ? lasting(event, start)
          : usualEnd(start);
    checkOrder(start, end, owners);
    // The one that a series is made of is all of it, by whichever id somebody came to it.
    if (aimed.id === event.id && aimed.seriesId !== ownId(aimed)) return { start, end };
    // The series begins as many days earlier or later as this one of it moves, at the new time.
    const day = (t: EventTime): string => (t.kind === 'timed' ? t.at.slice(0, 10) : t.date);
    const days = Temporal.PlainDate.from(day(event.start)).until(day(start), { largestUnit: 'day' }).days;
    const first = dayAfter(day(aimed.start), days);
    // A rule goes by the clock, and the clock alone always means the first of two times that look alike.
    if (start.kind === 'timed' && start.second === true)
      throw new XinuError(
        'invalid_argument',
        'a series cannot begin at the second of two times that look alike',
        {
          field: 'start',
        },
      );
    const begins: EventTime =
      start.kind === 'timed'
        ? { ...start, at: `${first}T${start.at.slice(11)}` }
        : { kind: 'all_day', date: first };
    const { lasts } = event;
    const isAsLong = c.end === undefined && lasts !== undefined && start.kind === event.start.kind;
    const said = { start: begins, end: lasting({ start, end, ...(isAsLong ? { lasts } : {}) }, begins) };
    if (aimed.recurrence === undefined || c.recurrence !== undefined) return said;
    const rule = movedRule(parseRule(aimed.recurrence), aimed.start, begins);
    if (rule === null)
      throw new XinuError('invalid_argument', 'say with `recurrence` on which days it repeats then', {
        field: 'recurrence',
      });
    return { ...said, recurrence: ruleText(rule) };
  }

  async #delete(args: DeleteArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { b, found, aimed, scope, ahead, seen } = await this.#look(args, a, ctx);
    this.#mayTouch(found, 'delete');
    // A server may write to everybody in it about that, and nobody here could say to whom it did (rule 35).
    if (!b.invites && (othersIn(aimed).length > 0 || !aimed.isMine))
      throw new XinuError(
        'unsupported',
        'other people are in this event, so the owner deletes it in their calendar app, which tells them',
      );
    const before: EventDraft = {
      ...draftOf(aimed),
      ...(aimed.reminder === undefined ? {} : { reminder: aimed.reminder }),
      ...daysIn(aimed),
    };
    // From a meeting of somebody else only the owner goes, and whoever called it is told.
    const isOfOther = !aimed.isMine && isMeeting(aimed) && aimed.organiser !== undefined;
    const people = isOfOther ? [aimed.organiser ?? ''] : before.attendees;
    const isWhole = aimed.hidden.length === 0 || b.id === 'google';
    const isSeries = found.event.seriesId !== null && scope === 'all';
    // Whoever was in it has been told that it is off, and nothing takes that back.
    const isAlone = people.length === 0 && aimed.attendeesKnown;
    const comesBack = isWhole && !isSeries && isAlone && aimed.comesBack === true;
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'delete', ...atOf(aimed), title: aimed.title },
      ...{ scope: found.event.seriesId === null ? null : scope, before, after: null },
      ...{ attendees: people.map(handleOf), hidesPeople: !aimed.attendeesKnown, ahead },
      ...{ told: this.#told(a, people), rooms: aimed.rooms, seen, asInvited: null, hidden: [], comesBack },
      canUndo: comesBack && isOnlyOwners(people, aimed, seen),
    };
  }

  async #respond(args: RespondArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { found, aimed, scope, seen } = await this.#look(args, a, ctx);
    this.#mayTouch(found, 'answer');
    if (aimed.isMine || aimed.myResponse === undefined)
      throw new XinuError('invalid_argument', 'the owner is not invited to this event');
    const people = [aimed.organiser ?? ''].filter((x) => x !== '');
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'respond', ...atOf(aimed), title: aimed.title },
      ...{ scope: found.event.seriesId === null ? null : scope, response: args.response },
      before: { start: aimed.start, end: aimed.end },
      after: null,
      ...(args.comment === undefined ? {} : { comment: args.comment }),
      ...{ attendees: people.map(handleOf), hidesPeople: people.length === 0, told: this.#told(a, people) },
      ...{ rooms: [], seen, asInvited: null, hidden: [], ahead: 0, comesBack: false, canUndo: false },
    };
  }

  /** The event as it is now, if it is still the one that the bot has read. */
  #look(
    args: { eventId: string; version?: string; scope?: Scope | 'following' },
    a: Account,
    ctx: ToolContext,
  ): Promise<Look> {
    const { calendar } = this.#p;
    const { scope: said } = args;
    if (said === 'following')
      throw new XinuError(
        'unsupported',
        'a series changes as a whole, or one of it alone; not from one day on',
      );
    return calendar.at(
      a,
      async (b, c) => {
        const found = await calendar.getIn(a, b, c, args.eventId);
        const { event } = found;
        if (args.version !== undefined && event.version !== args.version) throw new ChangedMeanwhile('event');
        if (event.seriesId !== null && said === undefined)
          throw new XinuError(
            'invalid_argument',
            'it repeats: say with `scope` whether "this" one or "all"',
            {
              field: 'scope',
            },
          );
        const scope = said ?? 'this';
        const isAll = scope === 'all' && event.seriesId !== null;
        const series = event.seriesId ?? '';
        // The id that comes back when a series is made leads to all of it, and never to one.
        if (!isAll && series === ownId(event))
          throw new XinuError(
            'invalid_argument',
            'this is the id of the whole series: list the calendar and give the id of the one that is meant, or say "all"',
            { field: 'scope' },
          );
        const aimed =
          isAll && series !== ownId(event)
            ? await calendar.getIn(a, b, c, idOf(found.calendar.id, series))
            : found;
        const ahead = isAll ? await b.ahead(c, found.calendar, series, ctx.clock.now(), MOST_AT_ONCE + 1) : 0;
        return {
          ...{ b, found, aimed: aimed.event, scope, ahead, own: await b.me(c) },
          seen: aimSeen(await b.audience(c, found.calendar)),
        };
      },
      { signal: ctx.signal },
    );
  }
  #mayTouch({ calendar, event }: Found, what: string): void {
    if (event.version === '')
      throw new XinuError(
        'unsupported',
        `the service does not say whether this event is still as it was read, so nobody can ${what} it from here`,
      );
    if (!calendar.writable)
      throw new XinuError(
        'unsupported',
        `the owner may only read this calendar, so nobody can ${what} it here`,
      );
  }
  #place(a: Account, x: CalendarInfo): Pick<Aim, 'account' | 'calendarId' | 'calendar'> {
    return { account: a.id, calendarId: x.id, calendar: x.name };
  }
  #told(a: Account, handles: readonly string[]): Told[] {
    return this.#p.store().readTx((r) => toldOf(r, a, handles));
  }
}

/** How many events a new one makes, counted no further than one more than go without a signature. */
function timesOf(d: EventChanges): number {
  if (d.recurrence === undefined || d.recurrence === '' || d.start === undefined || d.end === undefined)
    return 0;
  return countOf(parseRule(d.recurrence), d.start, d.end, MOST_AT_ONCE)?.n ?? MOST_AT_ONCE + 1;
}
const isOnlyOwners = (people: readonly string[], e: CalendarEvent, seen: AimSeen): boolean =>
  people.length === 0 && e.attendeesKnown && e.rooms.length === 0 && seen.audience === 'only_owner';

/** What a standing permission can name: inviting exactly these people, or this calendar with those who see it. */
export function subjectsOf(target: JsonObject): Subject[] {
  const aim = target as Partial<Aim>;
  if (aim.account === undefined || aim.act === 'respond' || aim.hidesPeople !== false) return [];
  const handles = (aim.told ?? []).map((x) => x.handle).sort();
  if (handles.length > 0) return [{ kind: 'recipients', account: aim.account, handles }];
  const { seen, calendarId = '', calendar = '' } = aim;
  // Where the service does not say who sees it, nobody could tell when a permission ends, so there is none.
  if (seen === undefined || seen === null || seen.audience === 'unknown') return [];
  return [calendarSubject(aim.account, { id: calendarId, name: calendar }, seen)];
}
/** A calendar as a permission for it is signed: for those who see it now. */
export const calendarSubject = (
  account: string,
  x: Pick<CalendarInfo, 'id' | 'name'>,
  { audience, readers }: AimSeen,
): Extract<Subject, { kind: 'calendar' }> => ({
  ...{ kind: 'calendar', account, calendar: x.id, name: x.name.slice(0, MOST_NAME), audience, readers },
});
const MOST_NAME = 200;
