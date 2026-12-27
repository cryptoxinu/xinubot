import type { Json, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { othersFirst } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import type { BehindKey, FoundFiring, Look, TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import type { Store } from '../../store/index.ts';
import { eventFacts } from '../../tools/calendar/words.ts';
import { bindingIn, partBehind, reasonIn } from '../shared/account-work.ts';
import {
  type CalendarConnector,
  type CalendarEvent,
  LONGEST_MS,
  type Look as CalendarLook,
} from './index.ts';
import { type Side, countStart, isOpen, noteOpen, runsBehind } from './started-by.ts';
import { dayIn } from './time.ts';
import type { Vouches } from './whose.ts';

type CalendarTrigger = Extract<Trigger, { kind: 'calendar' }>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** So often the calendars are asked, and so far ahead the times are known. */
const EVERY_MINUTES = 5;
const AHEAD_MS = 2 * DAY;
/** One that is late by no more than this came on time. */
const ON_TIME_MS = 2 * MINUTE;
/** So long after its time a follow-up is still made up for, as with one that comes every day. */
const LATE_MS = 12 * 60 * MINUTE;
/** After a very long time only what may still count is gone through. */
const BACK_MS = 2 * DAY;

/**
 * `from`: the last look that was a whole one. `known`: those whose time had come by then. `next`: the first time that lies
 * ahead. `binding`: whose sign-in it was, for the calendars of somebody else are new ones, and what is in them already starts
 * nothing. `round`: a look that is not over yet.
 */
interface State {
  binding: number;
  from: number;
  known: string[];
  next: number | null;
  round?: Round;
}
/**
 * A calendar can hold more in two days than one look reads. Then the next one goes on where this one ended, over the same
 * time, and only once all of it was read does `from` move on. What was found on the way starts its work at once.
 */
interface Round {
  /** When it began, and so where its time ends. */
  at: number;
  /** What was there when the watch began starts nothing. */
  isFirst: boolean;
  /** Where each calendar goes on, for each side. */
  rest: Partial<Record<Side, Record<string, string>>>;
  isClean: boolean;
  looks: number;
}
/** So long one round may be, about 100,000 events of one calendar. Whatever lies behind that is not looked at. */
const MOST_LOOKS = 40;
const LONGEST_ROUND_MS = 30 * MINUTE;
/** So many open invitations are written down at a time. */
const NOTED_AT_ONCE = 200;

interface Due {
  key: string;
  at: number;
  side: Side;
  event: CalendarEvent;
  /** The name of its calendar. */
  calendar: string;
  by: Vouches;
}

/** The moment that counts: before an event its beginning, and after it its end, for either can be moved alone. */
const momentOf = (e: CalendarEvent, side: Side): number => (side === 'before' ? e.startUtc : e.endUtc);
const timeFor = (moment: number, side: Side, offset: number): number =>
  side === 'before' ? moment - offset * MINUTE : moment + offset * MINUTE;
const keyOf = (e: CalendarEvent, side: Side, offset: number): string =>
  `cal:${e.accountId}:${e.id}:${momentOf(e, side)}:${side}:${offset}`;
const partsOf = (key: string): { moment: number; side: Side; at: number } | null => {
  const [, moment, side, offset] = /:(\d+):(before|after):(\d+)$/.exec(key) ?? [];
  if (moment === undefined) return null;
  const of = { moment: Number(moment), side: side as Side };
  return { ...of, at: timeFor(of.moment, of.side, Number(offset)) };
};
/** The short name of the calendar in which the event of a key was found. */
const calendarIn = (key: string): string => /^cal:[^:]+:([0-9a-f]{8})\./.exec(key)?.[1] ?? '';
/** The id of that event, as everybody here names it. */
const eventIn = (key: string): string => /^cal:[^:]+:(.+):\d+:(?:before|after):\d+$/s.exec(key)?.[1] ?? '';
const silent = (n: number): XinuError =>
  new XinuError('provider_error', `${n} of the calendars of this account did not answer`);
const ofNobody = (): XinuError =>
  new XinuError(
    'unsupported',
    'the service does not say whose the calendars of this account are, and only those of the owner start work',
  );
/** The Watcher counts no failure for it and asks again a little later. */
const unreachable = (): XinuError =>
  new XinuError('tool_failed', 'the calendars cannot be reached now', { reason: 'offline' });
const isOffline = (e: unknown): boolean => e instanceof XinuError && e.details?.['reason'] === 'offline';
const offline = (e: unknown): never => {
  throw reasonIn(e) === 'server_unreachable' ? unreachable() : e;
};
/** The connection works and its calendars alone do not: their card tells the owner, and that is no failure here. */
function requireWorking(a: Account): void {
  if (a.state !== 'ok' || a.paused) throw unreachable();
}
/** One that was called off or that the owner declined starts nothing (rule 15). */
const isOn = (e: CalendarEvent): boolean => e.status !== 'cancelled' && e.myResponse !== 'declined';

/**
 * Starts work so long before an event begins, or after it ends. The calendars are read anew at every look, so one that was
 * moved has its new time and one that was called off none. A whole day begins at midnight in the zone of its calendar.
 */
export function calendarSource(p: {
  clock: Clock;
  store: () => Store;
  calendar: Pick<CalendarConnector, 'row' | 'zone' | 'list' | 'each'>;
}): TriggerSource<CalendarTrigger> {
  const { calendar, clock } = p;
  const sidesOf = (t: CalendarTrigger): Side[] =>
    (['before', 'after'] as const).filter((side) => t[side] === true);

  /** The row of the calendars behind the account that a trigger names, and whose sign-in it has now. */
  const behind = (r: Reader, w: Watch<CalendarTrigger>): { a: Account; binding: number } => {
    const a = calendar.row(r, partBehind(r, w.trigger.account, 'calendar')?.id ?? '', w.space);
    return { a, binding: bindingIn(r, a) };
  };
  /** The calendars that are the owner's own: nothing begins for them when a meeting of somebody else does. */
  async function look(
    a: Account,
    range: { start: number; end: number },
    under: { signal: AbortSignal; binding: number },
    after?: ReadonlyMap<string, string>,
  ): Promise<CalendarLook> {
    requireWorking(a);
    const found = await calendar
      .list(a, range, {
        ...{ ...under, whose: 'own', isExact: true },
        ...(after === undefined ? {} : { after }),
      })
      .catch(offline);
    // Whoever waits for them would wait for ever, and hear nothing of it.
    if (after === undefined && found.names.size === 0 && found.ofNobody > 0) throw ofNobody();
    return found;
  }
  /** Every time of this trigger inside the range. */
  async function dueIn(
    w: Watch<CalendarTrigger>,
    side: Side,
    a: Account,
    r: { start: number; end: number },
    under: { signal: AbortSignal; binding: number },
    after?: ReadonlyMap<string, string>,
  ): Promise<{ due: Due[]; open: CalendarEvent[]; rest: Map<string, string>; isClean: boolean }> {
    const offset = w.trigger.offset * MINUTE;
    const by = side === 'before' ? offset : -offset;
    const range = { start: r.start + by, end: r.end + by };
    const { events, failed, names, rest, isClean, vouches } = await look(a, range, under, after);
    // One of which only some can be read tells what it can: it would never be whole, and all the others would wait for it.
    if (after === undefined && failed.length > 0 && failed.length >= names.size) throw silent(failed.length);
    const due = events
      .filter(isOn)
      .map((event) => ({
        ...{ key: keyOf(event, side, w.trigger.offset), side, event, by: vouches },
        calendar: names.get(event.calendarId) ?? '',
        at: timeFor(momentOf(event, side), side, w.trigger.offset),
      }))
      .filter((d) => d.at >= r.start && d.at < r.end);
    return { due, open: events.filter(isOpen), rest, isClean };
  }
  /** Written down in pieces, for a long calendar can be full of them. */
  async function noteAll(open: readonly CalendarEvent[], now: number, binding: number): Promise<void> {
    for (let at = 0; at < open.length; at += NOTED_AT_ONCE) {
      if (at > 0) await othersFirst();
      p.store().tx((t) => noteOpen(t, open.slice(at, at + NOTED_AT_ONCE), now, binding));
    }
  }
  /** Whether it may still start something, or came too late (rule 16). */
  const inTime = (w: Watch<CalendarTrigger>, d: Pick<Due, 'at' | 'side' | 'event'>, now: number): boolean => {
    // What is there to get ready for something comes too late once that has begun, by however little.
    if (d.side === 'before' && w.trigger.offset > 0) return now < d.event.startUtc;
    if (now - d.at <= ON_TIME_MS) return true;
    return d.side === 'after' && w.a.missed !== 'skip' && now - d.at <= LATE_MS;
  };

  return {
    everyMinutes: () => EVERY_MINUTES,
    check(r, w) {
      const { account, offset } = w.trigger;
      if (sidesOf(w.trigger).length === 0)
        throw new XinuError('invalid_argument', 'say whether before or after the events', {
          field: 'trigger',
        });
      if (offset * MINUTE > LONGEST_MS - AHEAD_MS)
        throw new XinuError('invalid_argument', 'at most a year', { field: 'trigger.offset' });
      if (partBehind(r, account, 'calendar') === null)
        throw new XinuError('invalid_argument', 'this connection has no calendar', {
          field: 'trigger.account',
        });
      behind(r, w);
    },
    nextAt: (_, state) => (state as unknown as State).next,
    async poll(w, given, signal): Promise<Look> {
      const now = clock.now();
      const { a, binding } = p.store().readTx((r) => behind(r, w));
      const known = given as unknown as State | null;
      const before = known?.binding === binding ? known : null;
      const going = before?.round;
      const round: Round = going ?? {
        ...{ at: now, isFirst: before === null, rest: {}, isClean: true, looks: 0 },
      };
      const from = going === undefined ? Math.max(before?.from ?? now, now - BACK_MS) : (before?.from ?? now);
      // One that was put in just now for in a few minutes is late already, and still worth a word until it begins.
      const late = w.trigger.offset * MINUTE;
      const due: Due[] = [];
      const rest: Round['rest'] = {};
      let { isClean } = round;
      for (const side of sidesOf(w.trigger)) {
        const after = going?.rest[side];
        if (going !== undefined && after === undefined) continue;
        const range = { start: from - (side === 'before' ? late : 0), end: round.at + AHEAD_MS };
        const places = after === undefined ? undefined : new Map(Object.entries(after));
        const found = await dueIn(w, side, a, range, { signal, binding }, places).catch((e: unknown) => {
          // A place in a long list does not hold for ever. Then it is read from its beginning at the next look.
          if (going === undefined || signal.aborted || isOffline(e)) throw e;
          return null;
        });
        isClean &&= found?.isClean === true;
        if (found === null) continue;
        due.push(...found.due);
        if (found.rest.size > 0) rest[side] = Object.fromEntries(found.rest);
        await noteAll(found.open, now, binding);
      }
      const come = due.filter((d) => d.at <= now).sort((x, y) => x.at - y.at);
      const told = new Set(before?.known);
      const zone = calendar.zone();
      const firings = come
        .filter((d) => (!round.isFirst || d.at > round.at) && !told.has(d.key))
        .map((d): FoundFiring => ({
          ...firingOf(w, d, zone),
          ...(inTime(w, d, now) ? {} : { over: 'missed' }),
          mayNot: (t) => countStart(t, d.event, { ...w, ...d }, { by: d.by, day: dayIn(now, zone), now }),
        }));
      const ahead = due.filter((d) => d.at > now).map((d) => d.at);
      const next = Math.min(going === undefined ? Infinity : (before?.next ?? Infinity), ...ahead);
      const all = [...new Set([...told, ...come.map((d) => d.key)])];
      const looks = round.looks + 1;
      const isMore = Object.keys(rest).length > 0;
      const base = { binding, next: next === Infinity ? null : next };
      if (isMore && looks < MOST_LOOKS && now - round.at < LONGEST_ROUND_MS) {
        const state: State = { ...base, from, known: all, round: { ...round, rest, isClean, looks } };
        return { firings, state: state as unknown as Json, more: true };
      }
      // What came to its time in a calendar that did not answer, or was not read to its end, is found once it is.
      const to = isClean && !isMore ? round.at : from;
      // Those that no look comes to again are let go.
      const isNear = (key: string): boolean => (partsOf(key)?.at ?? 0) >= to - late;
      const state: State = { ...base, from: to, known: all.filter(isNear) };
      return { firings, state: state as unknown as Json };
    },
    /** Right before the work: an event that was moved, declined, called off or made longer a minute ago starts nothing. */
    async confirm(w, keys, signal) {
      const { a, binding } = p.store().readTx((r) => behind(r, w));
      requireWorking(a);
      const all = await calendar.each(a, [...new Set(keys.map(eventIn))], { signal, binding }).catch(offline);
      // The answers took their time, and a word before something comes too late once it has begun.
      const now = clock.now();
      const [still, later]: [string[], string[]] = [[], []];
      for (const key of keys) {
        const [event, of] = [all.get(eventIn(key)), partsOf(key)];
        if (event === undefined || event === 'unsure') later.push(key);
        else if (event !== 'gone' && of !== null && isOn(event)) {
          const { side } = of;
          const isAsItWas = keyOf(event, side, w.trigger.offset) === key && sidesOf(w.trigger).includes(side);
          if (isAsItWas && of.at <= now && inTime(w, { at: of.at, side, event }, now)) still.push(key);
        }
      }
      // One of which nobody can say anything now keeps no other from its work.
      if (still.length === 0 && later.length > 0) throw silent(new Set(later.map(calendarIn)).size);
      return { keys: still, ...(later.length === 0 ? {} : { later }) };
    },
  };
}

function firingOf(w: Watch<CalendarTrigger>, d: Due, zone: string): FoundFiring {
  const { event, calendar, side } = d;
  const labels: Labels = {
    ...{ spaces: [w.space], private: true, untrusted: true, privateSources: [event.accountId] },
  };
  return {
    ...{ key: d.key, dueAt: d.at, labels },
    event: { minutes: w.trigger.offset, when: side, event: eventFacts(event, zone, calendar) },
    byRun: (r) => runsBehind(r, { ...event, now: event }, side),
  };
}
/** The same for a key alone, of a firing that is over. Google and CalDAV put the series into the name of each one of it. */
export const runsBehindKey: BehindKey = (r, key) => {
  const [, accountId, id, side] = /^cal:([^:]+):(.+):\d+:(before|after):\d+$/.exec(key) ?? [];
  if (accountId === undefined || id === undefined) return [];
  const [, seriesId = null] = /^[0-9a-f]{8}\.(.+)[._][^._]+$/s.exec(id) ?? [];
  return runsBehind(r, { accountId, id, seriesId }, side as Side);
};
