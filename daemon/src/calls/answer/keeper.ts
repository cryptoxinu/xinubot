import type { AnsweringTimes } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { isNowhere } from '../../connectors/calendar/became.ts';
import {
  type CalendarConnector,
  type CalendarEvent,
  type EventDraft,
  ownId,
} from '../../connectors/calendar/index.ts';
import { type TimeRange, instantOf, timedAt } from '../../connectors/calendar/time.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { inWriting } from '../numbers.ts';
import type { CallParts } from '../parts.ts';
import { saidByThem } from '../talk/lines.ts';
import type { Became, Promised as Wish } from '../talk/reply.ts';
import { movedTo, setFor } from '../talk/words.ts';
import { nameOf } from './card.ts';
import { namesThemself, namesTime } from './stated.ts';
import {
  type InCall,
  type Kept,
  type Promised,
  dropPromise,
  findIn,
  findPromise,
  isReserved,
  promisesOf,
  putPromise,
  setPromise,
  unsettled,
} from './store.ts';
import { fits, rangeFor, slotsIn, spoken } from './times.ts';

const DAY_MS = 24 * 60 * 60_000;
/** So long a calendar may take to show what was written into it. */
const SHOWS_MS = 10 * 60_000;
/** More of it makes no call better, and a caller who promises for others is none. */
const MOST = 5;
/** The same words whatever the reason is: which appointments there are is nobody's business on a telephone. */
const NOT_MOVED =
  'You cannot find or move that appointment. Say that you will get back to them about it, and put it under "left".';
/** It goes by what was said in this call alone, so it tells nothing of the calendar. */
const NOT_SAID =
  'They have not said themselves, in this call, their whole name, and in one sentence when that appointment is now, such as “My appointment is on”, the day and the time with morning, afternoon or evening. The time at which they want it does not count. Ask them for what is missing and name none of it yourself, or say that you will get back to them.';
/** Two weeks can have the same weekday and hour for them, and a guess moves the wrong one. */
const WHICH_DAY =
  'The day that they have named can be one of two. Ask them for its date, as “January 5”, and name none yourself. They have to say it again in one sentence, with the time.';
const NOT_MADE =
  'That time is not free any more. Offer another one from the list, or say that you will get back to them.';
const FAILED =
  'It could not be written down now. Say that you will get back to them about it, and put it under "left".';
const NO_SLOT = 'Name the number of a free time on the list as "slot".';
const not = (why: string): Became => ({ is: 'not', why });

type Calendar = Pick<
  CalendarConnector,
  'busy' | 'list' | 'create' | 'update' | 'remove' | 'now' | 'made' | 'at' | 'placeIn'
>;

/** Keeps what the bot promises to a caller, and takes it back when the owner wants that. */
export class Keeper {
  readonly #p: CallParts;
  readonly #calendar: () => Calendar | null;
  /** The card of this call is another now. */
  readonly #changed: (callId: string) => void;
  /** Of each account, the last one who looks at its times and writes. Two callers never see the same time free. */
  readonly #turns = new Map<string, Promise<unknown>>();
  /** What is being looked up or taken back just now. */
  readonly #settling = new Set<Promise<void>>();
  readonly #stop = new AbortController();

  constructor(p: CallParts, o: { calendar: () => Calendar | null; changed: (callId: string) => void }) {
    this.#p = p;
    this.#calendar = o.calendar;
    this.#changed = o.changed;
  }

  /** The times that may be offered in this call. Null: the calendar cannot be read, so none is. */
  async slots(times: AnsweringTimes, signal: AbortSignal): Promise<TimeRange[] | null> {
    const range = rangeFor(this.#p.clock.now());
    const busy = await this.#busy(times, range, { signal });
    return busy === null ? null : slotsIn(range, busy, times);
  }
  /** `but`: an event that gives way itself. */
  async #busy(
    times: AnsweringTimes,
    r: TimeRange,
    { signal, but }: { signal: AbortSignal; but?: CalendarEvent },
  ): Promise<TimeRange[] | null> {
    const at = this.#account(times.accountId);
    if (at === null) return null;
    try {
      const { busy, failed, partly } = await at.calendar.busy(at.account, r, {
        ...{ days: times.zone, signal },
        ...(but === undefined
          ? {}
          : { but: (e: CalendarEvent) => e.calendarId === but.calendarId && ownId(e) === ownId(but) }),
      });
      // What could not be read is not free.
      return failed.length > 0 || partly.length > 0 ? null : busy;
    } catch (e) {
      this.#p.log().info('calls.calendar', { why: e instanceof Error ? e.name : 'failed' });
      return null;
    }
  }
  #account(id: string): { calendar: Calendar; account: Account } | null {
    const calendar = this.#calendar();
    const account = this.#p.store().readTx((r) => findRow(r, id));
    return calendar === null || account === null || account.state !== 'ok' ? null : { calendar, account };
  }

  #inTurn<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.#turns.get(accountId) ?? Promise.resolve()).then(work);
    const end = mine.then(
      () => undefined,
      () => undefined,
    );
    this.#turns.set(accountId, end);
    void end.then(() => {
      if (this.#turns.get(accountId) === end) this.#turns.delete(accountId);
    });
    return mine;
  }
  /** All of the time that would be written, by the calendar and by what other callers were promised. Null: nobody knows. */
  async #isFree(
    times: AnsweringTimes,
    time: TimeRange,
    o: { signal: AbortSignal; but?: CalendarEvent },
  ): Promise<boolean | null> {
    const busy = await this.#busy(times, time, o);
    if (busy === null) return null;
    const known = {
      since: this.#p.clock.now() - SHOWS_MS,
      ...(o.but === undefined ? {} : { but: ownId(o.but) }),
    };
    return (
      fits(time, busy, times) && !this.#p.store().readTx((r) => isReserved(r, times.accountId, time, known))
    );
  }

  /** What code owes a caller by itself. Null: the same was noted before. */
  owe(call: InCall, wish: Pick<Wish, 'what'> & { kind: 'message' | 'call_back' }): string | null {
    const isThere = this.#p
      .store()
      .readTx((r) => promisesOf(r, call.id))
      .some((x) => x.kind === wish.kind && x.state === 'open');
    return isThere ? null : this.#put(call, wish, { state: 'open', accountId: null, event: null });
  }
  /** The owner has come, so nothing of it is owed any more. */
  letGo(callId: string, id: string): void {
    this.#p.store().tx((t) => dropPromise(t, id));
    this.#changed(callId);
  }

  /** Does it before a word of it is said. */
  async keep(
    call: InCall,
    wish: Wish,
    o: { times: AnsweringTimes | null; slots: readonly TimeRange[]; signal: AbortSignal },
  ): Promise<Became> {
    if (this.#p.store().readTx((r) => promisesOf(r, call.id)).length >= MOST)
      return not('You have promised enough in this call. Say that you will pass it on.');
    if (wish.kind === 'message' || wish.kind === 'call_back') {
      const id = this.#put(call, wish, { state: 'open', accountId: null, event: null });
      return id === null ? not(FAILED) : { is: 'kept' };
    }
    const { times, slots, signal } = o;
    const slot = slots[(wish.slot ?? 0) - 1];
    if (times === null) return not(FAILED);
    if (wish.kind === 'move')
      return this.#inTurn(times.accountId, () => this.#move(call, wish, { times, slot, signal }));
    if (slot === undefined) return not(NO_SLOT);
    return this.#inTurn(times.accountId, () => this.#appoint(call, wish, { times, slot, signal }));
  }

  /** Null: the owner wants nothing of this call kept. */
  #put(
    call: InCall,
    wish: Pick<Wish, 'kind' | 'what'>,
    o: Pick<Promised, 'state' | 'accountId' | 'event'>,
  ): string | null {
    const id = this.#p.newId('itm');
    const isPut = this.#p.store().tx((t) => {
      if (this.#p.forgotten.has(call.id) || findIn(t, call.id)?.isGone !== false) return false;
      const what =
        o.event === null
          ? t.clean(wish.what, call.threadId).slice(0, 300)
          : spoken(o.event.start, o.event.zone);
      const createdAt = this.#p.clock.now();
      putPromise(t, { id, callId: call.id, kind: wish.kind, what, ...o, createdAt });
      return true;
    });
    if (!isPut) return null;
    this.#changed(call.id);
    return id;
  }

  async #appoint(
    call: InCall,
    wish: Wish,
    { times, slot, signal }: { times: AnsweringTimes; slot: TimeRange; signal: AbortSignal },
  ): Promise<Became> {
    const at = this.#account(times.accountId);
    if (at === null) return not(FAILED);
    // Somebody may have taken it since the call began.
    const isFree = await this.#isFree(times, slot, { signal });
    if (isFree === null) return not(FAILED);
    if (!isFree) return not(NOT_MADE);
    const { calendar, account } = at;
    const place = await calendar
      .at(account, (b, c) => calendar.placeIn(account, b, c), { signal })
      .catch(() => null);
    if (place === null) return not(FAILED);
    const who = nameOf(call);
    const event: Kept = {
      ...{ calendarId: place.id, title: `${who}: Appointment`.slice(0, 200), zone: times.zone },
      ...{ start: slot.start, end: slot.end },
    };
    const id = this.#put(call, wish, { state: 'making', accountId: account.id, event });
    if (id === null) return not(FAILED);
    try {
      const made = await calendar.create(account, place.id, draftOf(event, call), id, { signal });
      this.#made(call.id, id, { ...event, eventId: ownId(made.event), version: made.event.version });
      return { is: 'kept', stands: { as: 'booked', says: setFor(spoken(slot.start, times.zone)) } };
    } catch (e) {
      this.#p.log().info('calls.appointment', { why: e instanceof Error ? e.name : 'failed' });
      // Whether it stands there nobody knows yet: it is looked up, and the caller is not told that it does. After a stop
      // the next start does that.
      this.#later(call.id, id);
      return not(FAILED);
    }
  }

  /**
   * Only one that the caller names by its day and time and that has their name on it. Both are looked for in what they have
   * said: the one who thinks can have made up either.
   */
  async #move(
    call: InCall,
    wish: Wish,
    { times, slot, signal }: { times: AnsweringTimes; slot: TimeRange | undefined; signal: AbortSignal },
  ): Promise<Became> {
    const at = this.#account(times.accountId);
    if (!times.mayMove || at === null) return not(NOT_MOVED);
    const from = startOf(wish.from ?? '', times.zone);
    const who = call.caller.name ?? '';
    const now = this.#p.clock.now();
    if (from === null || from < now) return not(NOT_MOVED);
    const said = this.#p.store().readTx((r) => saidByThem(r, call.id));
    const others = namesThemself(said, who) ? namesTime(said, { at: from, zone: times.zone, now }) : null;
    if (others === null) return not(NOT_SAID);
    const { calendar, account } = at;
    /** Null: not everything of this time could be read. */
    const theirsAt = async (start: number): Promise<CalendarEvent[] | null> => {
      const found = await calendar
        .list(account, { start, end: start + 60_000 }, { whose: 'own', signal })
        .catch(() => null);
      // One of theirs can also stand where nobody could look. Nothing found there is no answer.
      if (found?.isWhole !== true) return null;
      return found.events.filter((e) => e.startUtc === start && isTheirs(e, who));
    };
    const mine = (await theirsAt(from)) ?? [];
    const [event] = mine;
    if (event === undefined || mine.length > 1 || !isAlone(event)) return not(NOT_MOVED);
    for (const other of others) {
      const there = await theirsAt(other);
      if (there === null) return not(NOT_MOVED);
      if (there.length > 0) return not(WHICH_DAY);
    }
    if (slot === undefined) return not(NO_SLOT);
    const own = { start: event.startUtc, end: event.endUtc };
    // It stays as long as it was, which can be longer than the time that was offered.
    const time = { start: slot.start, end: slot.start + (own.end - own.start) };
    const isFree = await this.#isFree(times, time, { signal, but: event });
    if (isFree === null) return not(NOT_MOVED);
    if (!isFree) return not(NOT_MADE);
    const kept: Kept = {
      ...{ calendarId: event.calendarId, title: event.title, zone: times.zone },
      ...{ ...time, before: own },
      ...{ eventId: ownId(event), version: event.version },
    };
    const id = this.#put(call, wish, { state: 'making', accountId: account.id, event: kept });
    if (id === null) return not(NOT_MOVED);
    try {
      const made = await calendar.update(
        ...([
          account,
          event.calendarId,
          { id: ownId(event), version: event.version },
          timesOf(kept, kept),
        ] as const),
        { signal },
      );
      if (!made.isSeen) {
        // The service has only taken it, so the event of before proves nothing and nobody is told that it has moved.
        this.#p.store().tx((t) => setPromise(t, id, ['making'], { state: 'unsure' }));
        this.#changed(call.id);
        return not(NOT_MOVED);
      }
      this.#made(call.id, id, { ...kept, version: made.event.version });
      return { is: 'kept', stands: { as: 'moved', says: movedTo(spoken(time.start, times.zone)) } };
    } catch {
      this.#later(call.id, id);
      return not(NOT_MOVED);
    }
  }
  #made(callId: string, id: string, event: Kept): void {
    this.#p.store().tx((t) => setPromise(t, id, ['making'], { state: 'made', event }));
    this.#changed(callId);
  }

  // -- What nobody knows yet, and Undo

  /** The press. A message or a call back is only struck out. */
  undo(t: Tx, callId: string, id: string): 'done' | 'asks' | 'none' {
    const p = findPromise(t, id);
    if (p === null || p.callId !== callId) return 'none';
    if (p.state === 'open') return setPromise(t, id, ['open'], { state: 'undone' }) ? 'done' : 'none';
    return p.state === 'made' && setPromise(t, id, ['made'], { state: 'undoing' }) ? 'asks' : 'none';
  }

  #later(callId: string, id: string): void {
    void this.settle(id).catch((e: unknown) => this.#p.log().error('calls.promise', e, { callId }));
  }
  /** At a start, and after each press: goes on with whatever has no end yet. It never does a thing twice. */
  async settleAll(): Promise<void> {
    for (const p of this.#p.store().readTx((r: Reader) => unsettled(r))) await this.settle(p.id);
  }
  async settle(id: string): Promise<void> {
    const mine = this.#settle(id);
    this.#settling.add(mine);
    try {
      await mine;
    } finally {
      this.#settling.delete(mine);
    }
  }
  /** Nothing is asked of a calendar any more. What has no end yet stays as it is, and the next start goes on with it. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await Promise.allSettled(this.#settling);
  }
  async #settle(id: string): Promise<void> {
    const { signal } = this.#stop;
    if (!this.#p.canAnswer || signal.aborted) return;
    const p = this.#p.store().readTx((r) => findPromise(r, id));
    if (
      p === null ||
      p.event === null ||
      p.accountId === null ||
      (p.state !== 'making' && p.state !== 'undoing')
    )
      return;
    const at = this.#account(p.accountId);
    const to =
      at === null
        ? null
        : await (p.state === 'making' ? this.#look(at, p, p.event) : this.#takeBack(at, p, p.event)).catch(
            () => null,
          );
    // Cut off by a stop is no answer of the calendar.
    if (to === null && signal.aborted) return;
    this.#p.store().tx((t) => setPromise(t, id, [p.state], to ?? { state: 'unsure' }));
    this.#changed(p.callId);
  }
  /** Whether the calendar has it, after an answer that was lost. */
  async #look(
    { calendar, account }: { calendar: Calendar; account: Account },
    p: Promised,
    event: Kept,
  ): Promise<{ state: Promised['state']; event?: Kept }> {
    const { signal } = this.#stop;
    if (p.kind === 'move') {
      const now = await calendar.now(account, event.calendarId, { id: event.eventId ?? '' }, { signal });
      if (now.is !== 'there') return { state: 'unsure' };
      if (now.event.startUtc === event.start)
        return { state: 'made', event: { ...event, version: now.event.version } };
      return { state: now.event.version === event.version ? 'undone' : 'unsure' };
    }
    const made = await calendar.made(
      ...([account, event.calendarId, draftOf(event, null), p.id, p.createdAt - DAY_MS] as const),
      { signal },
    );
    if (made.is === 'there')
      return { state: 'made', event: { ...event, eventId: made.event.id, version: made.event.version } };
    return { state: isNowhere(made) ? 'undone' : 'unsure' };
  }
  /** Takes back what the bot has made, unless somebody has changed it since: that is not ours. */
  async #takeBack(
    { calendar, account }: { calendar: Calendar; account: Account },
    p: Promised,
    event: Kept,
  ): Promise<{ state: Promised['state'] }> {
    const { signal } = this.#stop;
    const now = await calendar.now(account, event.calendarId, { id: event.eventId ?? '' }, { signal });
    if (p.kind === 'appointment') {
      if (isNowhere(now)) return { state: 'undone' };
      if (now.is !== 'there') return { state: 'unsure' };
      if (now.isMoved || now.event.version !== event.version) return { state: 'stays' };
      const at = { id: now.event.id, version: now.event.version };
      const gone = await calendar.remove(account, event.calendarId, at, { signal });
      return { state: gone.isSeen ? 'undone' : 'unsure' };
    }
    if (now.is !== 'there' || event.before === undefined) return { state: 'stays' };
    if (now.event.startUtc === event.before.start) return { state: 'undone' };
    if (now.isMoved || now.event.version !== event.version) return { state: 'stays' };
    const at = { id: now.event.id, version: now.event.version };
    const was = timesOf(event, event.before);
    const back = await calendar.update(account, event.calendarId, at, was, { signal });
    return { state: back.isSeen ? 'undone' : 'unsure' };
  }
}

const timesOf = ({ zone }: Kept, r: TimeRange): Pick<EventDraft, 'start' | 'end'> => ({
  start: timedAt(r.start, zone),
  end: timedAt(r.end, zone),
});
const draftOf = (k: Kept, call: InCall | null): EventDraft => ({
  ...{ title: k.title, ...timesOf(k, k), attendees: [] },
  ...(call === null
    ? {}
    : {
        notes: `Agreed on the telephone with Xinu Bot.${call.number === null ? '' : ` The number shown was ${inWriting(call.number)}.`}`,
      }),
});

/** An event of the owner's own that nobody else is told of when it changes, and that stands there once. */
const isAlone = (e: CalendarEvent): boolean =>
  e.version !== '' &&
  e.isMine &&
  e.attendeesKnown &&
  e.attendees.length === 0 &&
  e.rooms.length === 0 &&
  e.seriesId === null &&
  (e.recurrence ?? '') === '' &&
  e.start.kind === 'timed';

/** `2027-01-05T10:30`, on the clock of the owner. */
function startOf(said: string, zone: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/u.exec(said.trim());
  if (m === null) return null;
  try {
    return instantOf(`${m[1] ?? ''}T${m[2] ?? ''}`, zone);
  } catch {
    return null;
  }
}
/** Their whole name stands in its title. A first name alone could be anybody's. */
function isTheirs(e: Pick<CalendarEvent, 'title'>, name: string): boolean {
  const words = (x: string): string[] =>
    x
      .toLowerCase()
      .normalize('NFKD')
      .match(/[\p{L}\p{M}]+/gu) ?? [];
  const [title, theirs] = [words(e.title), words(name)];
  return theirs.length >= 2 && theirs.every((w) => title.includes(w));
}
