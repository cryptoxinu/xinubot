import type { JsonObject } from '@xinu/proto';
import { busyRef } from '../../connections/registry.ts';
import type { Account } from '../../connections/types.ts';
import {
  type Busy,
  type CalendarConnector,
  type CalendarEvent,
  LONGEST_MS,
  type TimeRange,
  type Unread,
} from '../../connectors/calendar/index.ts';
import { dayIn, freeIn, joined, localIn, zoneNamed } from '../../connectors/calendar/time.ts';
import { handleOf } from '../../policy/case.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import {
  askEach,
  bounded,
  noAccount,
  notGiven,
  readAnswer,
  readLabels,
  underOf,
  whyNot,
} from '../account-answers.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { eventFacts, momentIn, nowText, spanText } from './words.ts';

const USUAL = 50;
/** Notes are read whole when few events are asked for, else only how they begin. */
const FEW = 3;
const WHOLE_NOTES = 20_000;
const SHORT_NOTES = 400;
const MOST_SPANS = 200;
/** Microsoft and Google tell of others for about so long at once. */
const OTHERS_MS = 60 * 24 * 60 * 60_000;
const MINUTES = 30;

export interface CalendarToolParts {
  clock: Pick<Clock, 'now'>;
  store: () => Store;
  calendar: CalendarConnector;
  /** The mail addresses of a person of this space. Throws `not_found` for one that is not there. */
  addressesOf: (space: string, person: string) => { name: string; id: string; addresses: string[] };
  /** Looks once more at what became of an action of which nobody knows it. */
  lookAgain: (actionId: string) => Promise<void>;
}
export interface ListArgs {
  account?: string;
  from: string;
  to: string;
  text?: string;
  limit?: number;
}
export interface FreeBusyArgs {
  accounts?: string[];
  from: string;
  to: string;
  minMinutes?: number;
  dayStart?: string;
  dayEnd?: string;
  timeZone?: string;
  with?: string[];
}

function rangeOf(a: { from: string; to: string }, zone: string): TimeRange {
  const r = { start: momentIn(a.from, 'from', zone), end: momentIn(a.to, 'to', zone, true) };
  if (r.end <= r.start) throw new XinuError('invalid_argument', '`to` is not after `from`', { field: 'to' });
  if (r.end - r.start > LONGEST_MS)
    throw new XinuError('invalid_argument', 'look at one year at a time at the most', { field: 'to' });
  return r;
}
/** The usual hours of a day. "On Thursday from six to eleven" says its own. */
function hoursOf(from: string, range: TimeRange, zone: string): { dayStart: string; dayEnd: string } {
  const [start, end] = [localIn(range.start, zone), localIn(range.end, zone)];
  const isOneDay = dayIn(range.start, zone) === dayIn(range.end - 1, zone);
  if (!from.includes('T') || !isOneDay) return { dayStart: '09:00', dayEnd: '18:00' };
  return {
    dayStart: start.slice(11, 16),
    dayEnd: end.slice(11, 16) === '00:00' ? '24:00' : end.slice(11, 16),
  };
}
const accountsIn = (p: CalendarToolParts, space: string, ids?: readonly string[]): Account[] =>
  ids === undefined
    ? p.calendar.accounts(space)
    : p.store().readTx((r) => [...new Set(ids)].map((id) => p.calendar.row(r, id, space)));

export async function list(p: CalendarToolParts, a: ListArgs, ctx: ToolContext): Promise<ToolResult> {
  const { calendar } = p;
  const zone = calendar.zone();
  const range = rangeOf(a, zone);
  const accounts = accountsIn(p, ctx.space, a.account === undefined ? undefined : [a.account]);
  if (accounts.length === 0) return noAccount();
  const { got, unread } = await askEach(accounts, ctx, (x) => calendar.list(x, range, underOf(p, x, ctx)));
  const [first] = unread;
  if (first !== undefined && got.length === 0) return notGiven(p, first, ctx);

  const wanted = a.text?.trim().toLowerCase() ?? '';
  const found = got
    .flatMap(({ value }) => value.events)
    .filter((e) => wanted === '' || wordsOf(e).includes(wanted))
    .sort((x, y) => x.startUtc - y.startUtc || x.endUtc - y.endUtc);
  const events = found.slice(0, a.limit ?? USUAL);
  const names = new Map(got.flatMap(({ value }) => [...value.names]));
  const most = events.length <= FEW ? WHOLE_NOTES : SHORT_NOTES;
  const texts: string[] = [];
  const facts = events.map((e) => {
    const one = eventFacts(e, zone, names.get(e.calendarId) ?? '');
    if (e.notes === undefined) return one;
    texts.push(bounded(`notes of ${e.id}`, 'an event', e.notes.slice(0, most)));
    // The first block is that of the facts.
    return { ...one, notesBlock: texts.length + 1, ...(e.notes.length > most ? { notesCut: true } : {}) };
  });
  const partly = got.flatMap(({ account, value }) => unreadIn(account, value));
  return readAnswer(
    {
      ...{ now: nowText(ctx.clock.now(), zone), zone, events: facts },
      ...(found.length > events.length ? { more: found.length - events.length } : {}),
      ...(unread.length + partly.length === 0
        ? {}
        : {
            incomplete: [...unread.map((u) => whyNot(p, u.account, u.error)), ...partly],
          }),
    },
    texts,
    readLabels(
      ctx.space,
      got.map(({ account }) => account.id),
    ),
  );
}
/** What is missing of an account, for a sentence to the owner. */
const unreadIn = (a: Account, { failed, partly }: Unread): string[] => [
  ...failed.map((name) => `${name} of ${a.label} did not answer`),
  ...partly.map((name) => `${name} of ${a.label} was not read whole`),
];
const wordsOf = (e: CalendarEvent): string =>
  [e.title, e.location, e.notes, e.organiser, ...e.attendees.flatMap((x) => [x.address, x.name])]
    .filter((x) => x !== undefined)
    .join('\n')
    .toLowerCase();

export async function freeBusy(p: CalendarToolParts, a: FreeBusyArgs, ctx: ToolContext): Promise<ToolResult> {
  const { calendar } = p;
  const owners = calendar.zone();
  const zone = a.timeZone === undefined ? owners : zoneNamed(a.timeZone);
  if (zone === null)
    throw new XinuError('invalid_argument', 'nobody knows this time zone; name one such as Europe/Vienna', {
      field: 'timeZone',
    });
  const range = rangeOf(a, zone);
  const asked = hoursOf(a.from, range, zone);
  const { dayStart = asked.dayStart, dayEnd = asked.dayEnd, minMinutes = MINUTES } = a;
  if (dayEnd <= dayStart)
    throw new XinuError('invalid_argument', '`dayEnd` is not after `dayStart`', { field: 'dayEnd' });
  const accounts = accountsIn(p, ctx.space, a.accounts);
  if (accounts.length === 0) return noAccount();
  const { got, unread } = await askEach(accounts, ctx, (x) =>
    calendar.busy(x, range, { ...underOf(p, x, ctx), days: owners }),
  );
  const [first] = unread;
  if (first !== undefined && got.length === 0) return notGiven(p, first, ctx);

  const others = await othersOf(p, accounts, a.with ?? [], range, ctx);
  const busy = joined([...got.flatMap(({ value }) => value.busy), ...others.busy], range);
  // Nobody meets in the past.
  const ahead = { start: Math.min(range.end, Math.max(range.start, ctx.clock.now())), end: range.end };
  const free = freeIn(ahead, busy, { dayStart, dayEnd, zone, minMinutes });
  const incomplete = [
    ...unread.map((u) => whyNot(p, u.account, u.error)),
    ...got.flatMap(({ account, value }) => unreadIn(account, value)),
    ...others.unknown.map((who) => `${who} does not let the owner see when they are busy`),
    ...others.partly.map((who) => `nobody says of the whole time whether ${who} is busy`),
  ];
  const spans = (all: readonly TimeRange[]): JsonObject[] =>
    all.slice(0, MOST_SPANS).map((r) => ({
      ...{ when: spanText(r.start, r.end, zone), start: iso(r.start), end: iso(r.end) },
    }));
  return readAnswer(
    {
      ...{ now: nowText(ctx.clock.now(), zone), zone, hours: `${dayStart}–${dayEnd}` },
      busy: spans(busy),
      // Whatever did not answer can be busy in any of these times, and then none of them is said to be free.
      ...(incomplete.length === 0 ? { free: spans(free) } : { maybeFree: spans(free), freeIsCertain: false }),
      ...(Math.max(busy.length, free.length) > MOST_SPANS ? { note: 'only the first are listed' } : {}),
      incomplete,
    },
    [],
    readLabels(
      ctx.space,
      // Of the owner alone it says nothing but when they are free. What other people let them see is of the whole calendar.
      got.map(({ account }) => ((a.with ?? []).length === 0 ? busyRef(account.id) : account.id)),
    ),
  );
}
const iso = (at: number): string => new Date(at).toISOString();

/** When other people are busy, by a calendar of theirs that the owner sees, or as the service tells it. */
async function othersOf(
  p: CalendarToolParts,
  accounts: readonly Account[],
  who: readonly string[],
  range: TimeRange,
  ctx: ToolContext,
): Promise<{ busy: TimeRange[]; unknown: string[]; partly: string[] }> {
  const people = who.map((x) =>
    x.includes('@') ? { name: x, addresses: [x] } : p.addressesOf(ctx.space, x),
  );
  if (people.length === 0) return { busy: [], unknown: [], partly: [] };
  if (range.end - range.start > OTHERS_MS)
    throw new XinuError('invalid_argument', 'with others, look at two months at a time at the most', {
      field: 'to',
    });
  const all = [...new Set(people.flatMap((x) => x.addresses.map(handleOf)))];
  const known = new Map<string, Busy>();
  // What an account cannot say another one may, so nothing that fails here ends the question.
  const { got } = await askEach(accounts, ctx, (x) => p.calendar.busyOf(x, all, range, underOf(p, x, ctx)));
  for (const { value } of got)
    for (const [address, { busy, whole, isMissing }] of value) {
      const before = known.get(address);
      known.set(address, {
        busy: [...(before?.busy ?? []), ...busy],
        whole: before?.whole === true || whole,
        isMissing: before?.isMissing === true || isMissing,
      });
    }
  // Whoever has two addresses can be busy by either of them.
  const isWhole = (x: { addresses: string[] }): boolean =>
    x.addresses.length > 0 &&
    x.addresses.every((h) => {
      const one = known.get(handleOf(h));
      return one?.whole === true && !one.isMissing;
    });
  const isSeen = (x: { addresses: string[] }): boolean => x.addresses.some((h) => known.has(handleOf(h)));
  const left = people.filter((x) => !isWhole(x));
  return {
    busy: [...known.values()].flatMap((x) => x.busy),
    unknown: left.filter((x) => !isSeen(x)).map((x) => x.name),
    partly: left.filter(isSeen).map((x) => x.name),
  };
}
