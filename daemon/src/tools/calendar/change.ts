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
  configOf,
  eventId as idOf,
  ownId,
} from '../../connectors/calendar/index.ts';
import { lasting, movedRule, parseRule, ruleText } from '../../connectors/calendar/recurrence.ts';
import { checkedTime, dayAfter, instantOf, localIn, utcOf } from '../../connectors/calendar/time.ts';
import { ChangedMeanwhile } from '../../connectors/shared/api-writer.ts';
import { parseHandle } from '../../connectors/shared/handles.ts';
import { RESET_HIDDEN, SIGN_IN_HIDDEN } from '../../connectors/shared/mask.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { handleOf } from '../../policy/case.ts';
import { isKnown, writtenLast } from '../../policy/correspondents.ts';
import type { ActionFacts, ToolContext } from '../types.ts';
import type { CalendarToolParts } from './read.ts';
import { cardText } from './card.ts';

/** More instances of a series than this go only with a signature on just that, as with files (rule 9). */
export const MOST_AT_ONCE = 20;
/** Of changes and deletions that go without asking, so that no run can empty a calendar one by one. */
const FREE_A_RUN = 5;
const FREE_A_DAY = 20;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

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
export type CreateArgs = Fields & { account?: string; calendarId?: string };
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
/** What is done, as the owner allows it. It is signed, and carried out from this alone. */
export interface Aim {
  act: 'create' | 'update' | 'delete' | 'respond';
  account: string;
  calendarId: string;
  calendar: string;
  /** Of the service. Null for one that is still to be made. */
  eventId: string | null;
  version: string | null;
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
  /** How many of a series still come, counted no further than one more than go without a signature. */
  ahead: number;
  canUndo: boolean;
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
    time: { kind: 'timed', at: localIn(instantOf(time.at, time.timeZone), own), timeZone: own },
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
    : {
        ...start,
        at: localIn(instantOf(start.at, start.timeZone) + HOUR_MS, start.timeZone),
      };

/** Addresses, in the one form in which they are compared. A person of this space stands for the address they have. */
function peopleOf(p: CalendarToolParts, space: string, given: readonly string[], own: string): string[] {
  const all = given.map((x) => {
    if (x.includes('@')) {
      const h = parseHandle('email', x);
      if (h === null)
        throw new XinuError('invalid_argument', 'one of these is no mail address', { field: 'attendees' });
      return h.value;
    }
    const { id, addresses } = p.addressesOf(space, x);
    const [only] = addresses;
    const picked =
      addresses.length === 1
        ? only
        : p.store().readTx((r) =>
            r
              .prepare('SELECT id FROM accounts WHERE space = ? ORDER BY id')
              .all([space])
              .map((a) => writtenLast(r, String(a['id']), addresses))
              .find((h) => h !== null),
          );
    if (picked === undefined)
      throw new XinuError(
        'invalid_argument',
        `"${x}" has more than one address: contacts.get with ${id} lists them. Ask the owner which, and name that address`,
        { field: 'attendees' },
      );
    return handleOf(picked);
  });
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
const othersIn = (e: CalendarEvent): string[] =>
  e.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
/** Others are invited, or may be. */
const isMeeting = (e: CalendarEvent): boolean => e.attendees.length > 0 || !e.attendeesKnown;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// -- What it would do

interface Look {
  b: CalendarBackend;
  found: Found;
  /** The event that is written to: this one, or the one that the series is made of. */
  aimed: CalendarEvent;
  scope: Scope;
  own: string;
  ahead: number;
}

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
    const own = aim.told.length === 0 && !aim.hidesPeople && aim.act !== 'respond';
    const target = aim as unknown as JsonObject;
    return {
      ...{ subject: subjectsOf(target)[0] ?? null, account: a.id, machine: 'host', target },
      risks: this.#isForGood(aim, a) ? ['permanent_delete'] : [],
      reach: own ? 'own' : 'others',
      keepsEarlier: own && this.#mayGoUnasked(aim, ctx),
      ...(aim.told.length === 0
        ? {}
        : { recipients: aim.told.map(({ account: by, handle }) => ({ account: by, handle })) }),
      payload: new TextEncoder().encode(cardText(aim, a.label, this.#p.calendar.zone())),
    };
  }

  #isForGood(aim: Aim, a: Account): boolean {
    if (aim.act !== 'delete') return false;
    return !this.#p.calendar.backend(a).keepsDeleted || aim.ahead > MOST_AT_ONCE;
  }
  /** A change that can be taken back, of one event, while the owner is there, and only so many of them (R-608). */
  #mayGoUnasked(aim: Aim, ctx: ToolContext): boolean {
    if (aim.act === 'create') return true;
    if (!aim.canUndo || aim.scope === 'all' || !ctx.attended) return false;
    const row = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT count(*) FILTER (WHERE run_id = ?) AS run, count(*) AS day FROM actions
           WHERE tool = 'calendar' AND operation IN ('update', 'delete') AND authorised_by = 'policy'
             AND dispatched_at > ?`,
        )
        .get([ctx.runId, ctx.clock.now() - DAY_MS]),
    );
    return Number(row?.['run']) < FREE_A_RUN && Number(row?.['day']) < FREE_A_DAY;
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
    const { place, own } = await calendar.at(
      a,
      async (b, c) => {
        const place = await calendar.placeIn(a, b, c, args.calendarId);
        const own = args.attendees === undefined ? '' : await b.me(c);
        return { place, own };
      },
      { signal: ctx.signal },
    );
    const attendees = peopleOf(this.#p, ctx.space, args.attendees ?? [], own);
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
      ...{ ahead: 0, canUndo: attendees.length === 0 },
    };
  }

  async #update(args: UpdateArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { calendar } = this.#p;
    const owners = calendar.zone();
    const { b, found, aimed, scope, own } = await this.#look(args, a, ctx);
    const { event } = found;
    this.#mayTouch(found, 'change');
    if (!event.isMine && isMeeting(aimed))
      throw new XinuError(
        'unsupported',
        `${event.organiser ?? 'somebody else'} called this meeting and only they can change it. The owner can answer it`,
      );
    const c = args.changes;
    const wanted: EventChanges = {
      ...(c.title === undefined ? {} : { title: c.title.trim() }),
      ...(c.location === undefined ? {} : { location: c.location }),
      ...(c.notes === undefined ? {} : { notes: c.notes }),
      ...(c.attendees === undefined ? {} : { attendees: peopleOf(this.#p, ctx.space, c.attendees, own) }),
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
    const isSame = (k: keyof EventDraft): boolean =>
      k === 'attendees' && wanted.attendees !== undefined
        ? same([...wanted.attendees].sort(), now.attendees.map(handleOf).sort())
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
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'update', eventId: ownId(aimed), version: aimed.version, title: aimed.title },
      ...{ scope: event.seriesId === null ? null : scope, before: pick(now, ''), after },
      ...{ attendees: [...new Set(people.map(handleOf))], hidesPeople: !aimed.attendeesKnown },
      ...{ told: this.#told(a, people), ahead: 0 },
      canUndo: people.length === 0 && aimed.attendeesKnown && hidden.length === 0,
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
    if (aimed.id === event.id) return { start, end };
    // The series begins as many days earlier or later as this one of it moves, at the new time.
    const day = (t: EventTime): string => (t.kind === 'timed' ? t.at.slice(0, 10) : t.date);
    const days = Temporal.PlainDate.from(day(event.start)).until(day(start), { largestUnit: 'day' }).days;
    const first = dayAfter(day(aimed.start), days);
    const begins: EventTime =
      start.kind === 'timed'
        ? { ...start, at: `${first}T${start.at.slice(11)}` }
        : { kind: 'all_day', date: first };
    const said = { start: begins, end: lasting({ start, end }, begins) };
    if (aimed.recurrence === undefined || c.recurrence !== undefined) return said;
    const rule = movedRule(parseRule(aimed.recurrence), aimed.start, begins);
    if (rule === null)
      throw new XinuError('invalid_argument', 'say with `recurrence` on which days it repeats then', {
        field: 'recurrence',
      });
    return { ...said, recurrence: ruleText(rule) };
  }

  async #delete(args: DeleteArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    const { b, found, aimed, scope, ahead } = await this.#look(args, a, ctx);
    this.#mayTouch(found, 'delete');
    // A server may write to everybody in it about that, and nobody here could say to whom it did (rule 35).
    if (!b.invites && (othersIn(aimed).length > 0 || !aimed.isMine))
      throw new XinuError(
        'unsupported',
        'other people are in this event, so the owner deletes it in their calendar app, which tells them',
      );
    const before = draftOf(aimed);
    // From a meeting of somebody else only the owner goes, and whoever called it is told.
    const isOfOther = !aimed.isMine && isMeeting(aimed) && aimed.organiser !== undefined;
    const people = isOfOther ? [aimed.organiser ?? ''] : before.attendees;
    const isWhole = aimed.hidden.length === 0 || b.id === 'google';
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'delete', eventId: ownId(aimed), version: aimed.version, title: aimed.title },
      ...{ scope: found.event.seriesId === null ? null : scope, before, after: null },
      ...{ attendees: people.map(handleOf), hidesPeople: !aimed.attendeesKnown, ahead },
      told: this.#told(a, people),
      canUndo: people.length === 0 && aimed.attendeesKnown && isWhole && b.canRestore(aimed),
    };
  }

  async #respond(args: RespondArgs, a: Account, ctx: ToolContext): Promise<Aim> {
    // Nobody could have asked for it, and text of an invitation is no request (rule 10).
    if (!ctx.attended)
      throw new XinuError('policy_blocked', 'an invitation is answered only while the owner is there');
    const { found, aimed, scope } = await this.#look(args, a, ctx);
    this.#mayTouch(found, 'answer');
    if (aimed.isMine || aimed.myResponse === undefined)
      throw new XinuError('invalid_argument', 'the owner is not invited to this event');
    const people = [aimed.organiser ?? ''].filter((x) => x !== '');
    return {
      ...this.#place(a, found.calendar),
      ...{ act: 'respond', eventId: ownId(aimed), version: aimed.version, title: aimed.title },
      ...{ scope: found.event.seriesId === null ? null : scope, response: args.response },
      before: { start: aimed.start, end: aimed.end },
      after: null,
      ...(args.comment === undefined ? {} : { comment: args.comment }),
      ...{ attendees: people.map(handleOf), hidesPeople: people.length === 0, told: this.#told(a, people) },
      ...{ ahead: 0, canUndo: false },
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
        const aimed =
          isAll && series !== ownId(event)
            ? (await calendar.getIn(a, b, c, idOf(found.calendar.id, series))).event
            : event;
        const ahead = isAll ? await b.ahead(c, found.calendar, series, ctx.clock.now(), MOST_AT_ONCE + 1) : 0;
        return { b, found, aimed, scope, ahead, own: await b.me(c) };
      },
      { signal: ctx.signal },
    );
  }
  #mayTouch({ calendar }: Found, what: string): void {
    if (!calendar.writable)
      throw new XinuError(
        'unsupported',
        `the owner may only read ${calendar.name}, so nobody can ${what} it here`,
      );
  }
  #place(a: Account, x: CalendarInfo): Pick<Aim, 'account' | 'calendarId' | 'calendar'> {
    return { account: a.id, calendarId: x.id, calendar: x.name };
  }
  #told(a: Account, handles: readonly string[]): Told[] {
    return this.#p.store().readTx((r) => toldOf(r, a, handles));
  }
}

/** What a standing permission can name: inviting exactly these people, or what others see of this calendar. */
export function subjectsOf(target: JsonObject): Subject[] {
  const aim = target as Partial<Aim>;
  if (aim.account === undefined || aim.act === 'respond' || aim.hidesPeople !== false) return [];
  const handles = (aim.told ?? []).map((x) => x.handle).sort();
  return [
    handles.length === 0
      ? { kind: 'account', account: aim.account }
      : { kind: 'recipients', account: aim.account, handles },
  ];
}
