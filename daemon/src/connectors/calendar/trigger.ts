import type { Json, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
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
  tagOf,
} from './index.ts';
import { type Side, countInvited, isWanted, runsBehind } from './started-by.ts';
import { dayIn } from './time.ts';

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
 * `from`: the last look. `known`: those whose time had come by then. `next`: the first time that lies ahead. `binding`: whose
 * sign-in it was, for the calendars of somebody else are new ones, and what is in them already starts nothing.
 */
interface State {
  binding: number;
  from: number;
  known: string[];
  next: number | null;
}
interface Due {
  key: string;
  at: number;
  side: Side;
  event: CalendarEvent;
  /** The name of its calendar. */
  calendar: string;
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
/** One that was called off or that the owner declined starts nothing (rule 15). */
const isOn = (e: CalendarEvent): boolean => e.status !== 'cancelled' && e.myResponse !== 'declined';

/**
 * Starts work so long before an event begins, or after it ends. The calendars are read anew at every look, so one that was
 * moved has its new time and one that was called off none. A whole day begins at midnight in the zone of its calendar.
 */
export function calendarSource(p: {
  clock: Clock;
  store: () => Store;
  calendar: Pick<CalendarConnector, 'row' | 'zone' | 'list'>;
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
  ): Promise<CalendarLook> {
    // The connection works and its calendars alone do not: their card tells the owner, and that is no failure here.
    if (a.state !== 'ok' || a.paused) throw unreachable();
    const found = await calendar
      .list(a, range, { ...under, whose: 'own', isExact: true })
      .catch((e: unknown) => {
        throw reasonIn(e) === 'server_unreachable' ? unreachable() : e;
      });
    // Whoever waits for them would wait for ever, and hear nothing of it.
    if (found.names.size === 0 && found.ofNobody > 0) throw ofNobody();
    return found;
  }
  /** Every time of this trigger inside the range. */
  async function dueIn(
    w: Watch<CalendarTrigger>,
    side: Side,
    a: Account,
    r: { start: number; end: number },
    under: { signal: AbortSignal; binding: number },
  ): Promise<{ due: Due[]; isWhole: boolean }> {
    const offset = w.trigger.offset * MINUTE;
    const by = side === 'before' ? offset : -offset;
    const range = { start: r.start + by, end: r.end + by };
    const { events, failed, names, isWhole } = await look(a, range, under);
    // One of which only some can be read tells what it can: it would never be whole, and all the others would wait for it.
    if (failed.length > 0 && failed.length >= names.size) throw silent(failed.length);
    const due = events
      .filter(isOn)
      .map((event) => ({
        ...{ key: keyOf(event, side, w.trigger.offset), side, event },
        calendar: names.get(event.calendarId) ?? '',
        at: timeFor(momentOf(event, side), side, w.trigger.offset),
      }))
      .filter((d) => d.at >= r.start && d.at < r.end);
    return { due, isWhole };
  }
  /** Whether it may still start something, or came too late (rule 16). */
  const inTime = (w: Watch<CalendarTrigger>, d: Due, now: number): boolean => {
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
      const from = Math.max(before?.from ?? now, now - BACK_MS);
      // One that was put in just now for in a few minutes is late already, and still worth a word until it begins.
      const late = w.trigger.offset * MINUTE;
      const due: Due[] = [];
      let isWhole = true;
      for (const side of sidesOf(w.trigger)) {
        const start = from - (side === 'before' ? late : 0);
        const found = await dueIn(w, side, a, { start, end: now + AHEAD_MS }, { signal, binding });
        due.push(...found.due);
        isWhole &&= found.isWhole;
      }
      const come = due.filter((d) => d.at <= now).sort((x, y) => x.at - y.at);
      const told = new Set(before?.known);
      const zone = calendar.zone();
      const firings = (before === null ? [] : come)
        .filter((d) => !told.has(d.key))
        .map((d): FoundFiring => ({
          ...firingOf(p.store(), w, d, zone),
          ...(inTime(w, d, now) ? {} : { over: 'missed' }),
          ...(isWanted(d.event)
            ? {}
            : {
                mayNot: (t) =>
                  countInvited(t, [w.bot, w.slug, String(w.member), d.key], {
                    ...{ sender: d.event.organiser ?? '', day: dayIn(now, zone), now },
                  }),
              }),
        }));
      // Those that no look comes to again are let go.
      const isNear = (key: string): boolean => (partsOf(key)?.at ?? 0) >= from - late;
      const ahead = due.filter((d) => d.at > now).map((d) => d.at);
      const state: State = {
        binding,
        // What came to its time in a calendar that did not answer is found once it does.
        from: isWhole ? now : from,
        known: [...new Set([...(isWhole ? [] : [...told].filter(isNear)), ...come.map((d) => d.key)])],
        next: ahead.length === 0 ? null : Math.min(...ahead),
      };
      return { firings, state: state as unknown as Json };
    },
    /** Right before the work: an event that was moved, declined, called off or made longer a minute ago starts nothing. */
    async confirm(w, keys, signal) {
      const { a, binding } = p.store().readTx((r) => behind(r, w));
      const still = new Set<string>();
      const missing = new Set(keys);
      // One that is not there may be in a calendar that was not read whole. The others say nothing of it.
      const unread = new Set<string>();
      for (const moment of new Set(keys.flatMap((k) => partsOf(k)?.moment ?? []))) {
        const range = { start: moment - MINUTE, end: moment + MINUTE };
        const { events, names, notWhole, isListed } = await look(a, range, { signal, binding });
        const read = new Set([...names.keys()].filter((id) => !notWhole.has(id)).map(tagOf));
        const there = new Set([...names.keys()].map(tagOf));
        for (const key of keys.filter((k) => partsOf(k)?.moment === moment))
          if (!read.has(calendarIn(key)) && (there.has(calendarIn(key)) || !isListed)) unread.add(key);
        const now = clock.now();
        for (const event of events.filter(isOn))
          for (const side of sidesOf(w.trigger)) {
            const key = keyOf(event, side, w.trigger.offset);
            const at = timeFor(momentOf(event, side), side, w.trigger.offset);
            const d = { key, at, side, event, calendar: names.get(event.calendarId) ?? '' };
            missing.delete(key);
            if (at <= now && inTime(w, d, now)) still.add(key);
          }
      }
      const unsure = [...missing].filter((k) => unread.has(k));
      if (unsure.length > 0) throw silent(new Set(unsure.map(calendarIn)).size);
      return { keys: keys.filter((k) => still.has(k)) };
    },
  };
}

function firingOf(store: Store, w: Watch<CalendarTrigger>, d: Due, zone: string): FoundFiring {
  const { event, calendar, side } = d;
  const labels: Labels = {
    ...{ spaces: [w.space], private: true, untrusted: true, privateSources: [event.accountId] },
  };
  const byRun = store.readTx((r) => runsBehind(r, { ...event, now: event }, side));
  return {
    ...{ key: d.key, dueAt: d.at, labels },
    event: { minutes: w.trigger.offset, when: side, event: eventFacts(event, zone, calendar) },
    ...(byRun.length === 0 ? {} : { byRun }),
  };
}
/** The same for a key alone, of a firing that is over. Google and CalDAV put the series into the name of each one of it. */
export const runsBehindKey: BehindKey = (r, key) => {
  const [, accountId, id, side] = /^cal:([^:]+):(.+):\d+:(before|after):\d+$/.exec(key) ?? [];
  if (accountId === undefined || id === undefined) return [];
  const [, seriesId = null] = /^[0-9a-f]{8}\.(.+)[._][^._]+$/s.exec(id) ?? [];
  return runsBehind(r, { accountId, id, seriesId }, side as Side);
};
