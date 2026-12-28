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
import type { Promised as Wish } from '../talk/reply.ts';
import {
  type InCall,
  type Kept,
  type Promised,
  findPromise,
  promisesOf,
  putPromise,
  setPromise,
  unsettled,
} from './store.ts';
import { overlaps, rangeFor, slotsIn, spoken } from './times.ts';

const DAY_MS = 24 * 60 * 60_000;
/** More of it makes no call better, and a caller who promises for others is none. */
const MOST = 5;
/** The same words whatever the reason is: which appointments there are is nobody's business on a telephone. */
const NOT_MOVED =
  'You cannot find or move that appointment. Say that you will get back to them about it, and put it under "left".';
const NOT_MADE =
  'That time is not free any more. Offer another one from the list, or say that you will get back to them.';
const FAILED =
  'It could not be written down now. Say that you will get back to them about it, and put it under "left".';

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

  constructor(p: CallParts, o: { calendar: () => Calendar | null; changed: (callId: string) => void }) {
    this.#p = p;
    this.#calendar = o.calendar;
    this.#changed = o.changed;
  }

  /** The times that may be offered in this call. Null: the calendar cannot be read, so none is. */
  async slots(times: AnsweringTimes, signal: AbortSignal): Promise<TimeRange[] | null> {
    const range = rangeFor(this.#p.clock.now());
    const busy = await this.#busy(times, range, signal);
    return busy === null ? null : slotsIn(range, busy, times);
  }
  async #busy(times: AnsweringTimes, r: TimeRange, signal: AbortSignal): Promise<TimeRange[] | null> {
    const at = this.#account(times.accountId);
    if (at === null) return null;
    try {
      const { busy, failed, partly } = await at.calendar.busy(at.account, r, { days: times.zone, signal });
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

  /** Does it before a word of it is said. Null: it is done. Else what the one who talks has to know. */
  async keep(
    call: InCall,
    wish: Wish,
    o: { times: AnsweringTimes | null; slots: readonly TimeRange[]; signal: AbortSignal },
  ): Promise<string | null> {
    if (this.#p.store().readTx((r) => promisesOf(r, call.id)).length >= MOST)
      return 'You have promised enough in this call. Say that you will pass it on.';
    if (wish.kind === 'message' || wish.kind === 'call_back') {
      this.#put(call, wish, { state: 'open', accountId: null, event: null });
      return null;
    }
    const { times, slots, signal } = o;
    const slot = slots[(wish.slot ?? 0) - 1];
    if (times === null) return FAILED;
    if (wish.kind === 'move') return this.#move(call, wish, { times, slot, signal });
    if (slot === undefined) return 'Name the number of a free time on the list as "slot".';
    return this.#appoint(call, wish, { times, slot, signal });
  }

  #put(call: InCall, wish: Wish, o: Pick<Promised, 'state' | 'accountId' | 'event'>): string {
    const id = this.#p.newId('itm');
    this.#p.store().tx((t) =>
      putPromise(t, {
        ...{ id, callId: call.id, kind: wish.kind, what: t.clean(wish.what, call.threadId).slice(0, 300) },
        ...{ ...o, createdAt: this.#p.clock.now() },
      }),
    );
    this.#changed(call.id);
    return id;
  }

  async #appoint(
    call: InCall,
    wish: Wish,
    { times, slot, signal }: { times: AnsweringTimes; slot: TimeRange; signal: AbortSignal },
  ): Promise<string | null> {
    const at = this.#account(times.accountId);
    if (at === null) return FAILED;
    // Somebody may have taken it since the call began.
    const busy = await this.#busy(times, slot, signal);
    if (busy === null) return FAILED;
    if (busy.some((b) => overlaps(b, slot))) return NOT_MADE;
    const { calendar, account } = at;
    const place = await calendar
      .at(account, (b, c) => calendar.placeIn(account, b, c), { signal })
      .catch(() => null);
    if (place === null) return FAILED;
    const who = call.caller.name ?? call.caller.maybe ?? 'Somebody who called';
    const event: Kept = {
      ...{ calendarId: place.id, title: `${who}: ${wish.what}`.slice(0, 200), zone: times.zone },
      ...{ start: slot.start, end: slot.end },
    };
    const id = this.#put(call, wish, { state: 'making', accountId: account.id, event });
    try {
      const made = await calendar.create(account, place.id, draftOf(event, call), id);
      this.#made(call.id, id, { ...event, eventId: ownId(made.event), version: made.event.version });
      return null;
    } catch (e) {
      this.#p.log().info('calls.appointment', { why: e instanceof Error ? e.name : 'failed' });
      // Whether it stands there nobody knows yet: it is looked up, and the caller is not told that it does.
      this.#later(call.id, id);
      return FAILED;
    }
  }

  /** Only one that the caller names by its time and that has their name on it. */
  async #move(
    call: InCall,
    wish: Wish,
    { times, slot, signal }: { times: AnsweringTimes; slot: TimeRange | undefined; signal: AbortSignal },
  ): Promise<string | null> {
    const at = this.#account(times.accountId);
    if (!times.mayMove || at === null) return NOT_MOVED;
    const from = startOf(wish.from ?? '', times.zone);
    const who = call.caller.name ?? '';
    if (from === null || from < this.#p.clock.now()) return NOT_MOVED;
    const { calendar, account } = at;
    const found = await calendar
      .list(account, { start: from, end: from + 60_000 }, { whose: 'own', signal })
      .catch(() => null);
    const mine = (found?.events ?? []).filter((e) => e.startUtc === from && isTheirs(e, who));
    const [event] = mine;
    if (event === undefined || mine.length > 1 || !isAlone(event)) return NOT_MOVED;
    if (slot === undefined) return 'Name the number of a free time on the list as "slot".';
    const busy = await this.#busy(times, slot, signal);
    if (busy === null) return NOT_MOVED;
    // The appointment itself is in its own way only where the new time touches the old one.
    const own = { start: event.startUtc, end: event.endUtc };
    if (busy.some((b) => overlaps(b, slot) && !(b.start >= own.start && b.end <= own.end))) return NOT_MADE;
    const kept: Kept = {
      ...{ calendarId: event.calendarId, title: event.title, zone: times.zone },
      ...{ start: slot.start, end: slot.start + (own.end - own.start), before: own },
      ...{ eventId: ownId(event), version: event.version },
    };
    const id = this.#put(call, wish, { state: 'making', accountId: account.id, event: kept });
    try {
      const made = await calendar.update(
        ...([
          account,
          event.calendarId,
          { id: ownId(event), version: event.version },
          timesOf(kept, kept),
        ] as const),
      );
      this.#made(call.id, id, { ...kept, version: made.event.version });
      return null;
    } catch {
      this.#later(call.id, id);
      return NOT_MOVED;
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
    const p = this.#p.store().readTx((r) => findPromise(r, id));
    if (p === null || p.event === null || p.accountId === null) return;
    const at = this.#account(p.accountId);
    const to =
      at === null
        ? null
        : await (p.state === 'making' ? this.#look(at, p, p.event) : this.#takeBack(at, p, p.event)).catch(
            () => null,
          );
    this.#p.store().tx((t) => setPromise(t, id, [p.state], to ?? { state: 'unsure' }));
    this.#changed(p.callId);
  }
  /** Whether the calendar has it, after an answer that was lost. */
  async #look(
    { calendar, account }: { calendar: Calendar; account: Account },
    p: Promised,
    event: Kept,
  ): Promise<{ state: Promised['state']; event?: Kept }> {
    if (p.kind === 'move') {
      const now = await calendar.now(account, event.calendarId, { id: event.eventId ?? '' });
      if (now.is !== 'there') return { state: 'unsure' };
      if (now.event.startUtc === event.start)
        return { state: 'made', event: { ...event, version: now.event.version } };
      return { state: now.event.version === event.version ? 'undone' : 'unsure' };
    }
    const made = await calendar.made(
      account,
      event.calendarId,
      draftOf(event, null),
      p.id,
      p.createdAt - DAY_MS,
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
    const now = await calendar.now(account, event.calendarId, { id: event.eventId ?? '' });
    if (p.kind === 'appointment') {
      if (isNowhere(now)) return { state: 'undone' };
      if (now.is !== 'there') return { state: 'unsure' };
      if (now.isMoved || now.event.version !== event.version) return { state: 'stays' };
      await calendar.remove(account, event.calendarId, { id: now.event.id, version: now.event.version });
      return { state: 'undone' };
    }
    if (now.is !== 'there' || event.before === undefined) return { state: 'stays' };
    if (now.event.startUtc === event.before.start) return { state: 'undone' };
    if (now.isMoved || now.event.version !== event.version) return { state: 'stays' };
    const at = { id: now.event.id, version: now.event.version };
    await calendar.update(account, event.calendarId, at, timesOf(event, event.before));
    return { state: 'undone' };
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

/** Of a promise, in words for the note to the owner. */
export const promiseWords = (p: Promised): string =>
  p.event === null ? p.what : `${p.what} (${spoken(p.event.start, p.event.zone)})`;
