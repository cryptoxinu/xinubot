import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import {
  type CalendarConnector,
  type CalendarEvent,
  LONGEST_MS,
  type TimeRange,
} from '../../connectors/calendar/index.ts';
import { freeIn, joined, zoneNamed } from '../../connectors/calendar/time.ts';
import { handleOf } from '../../policy/case.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import {
  type Unread,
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
  store: () => Store;
  calendar: CalendarConnector;
  /** The mail addresses of a person of this space. Throws `not_found` for one that is not there. */
  addressesOf: (space: string, person: string) => { name: string; addresses: string[] };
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
const accountsIn = (p: CalendarToolParts, space: string, ids?: readonly string[]): Account[] =>
  ids === undefined
    ? p.calendar.accounts(space)
    : p.store().readTx((r) => [...new Set(ids)].map((id) => p.calendar.row(r, id, space)));

/** Asks each account, and goes on with those that answer. */
async function each<T>(
  p: CalendarToolParts,
  accounts: readonly Account[],
  ctx: ToolContext,
  ask: (a: Account) => Promise<T>,
): Promise<{ got: { account: Account; value: T }[]; unread: Unread[] }> {
  const unread: Unread[] = [];
  const got = await Promise.all(
    accounts.map(async (account) => {
      try {
        return [{ account, value: await ask(account) }];
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        unread.push({ account, error });
        return [];
      }
    }),
  );
  return { got: got.flat(), unread };
}

export async function list(p: CalendarToolParts, a: ListArgs, ctx: ToolContext): Promise<ToolResult> {
  const { calendar } = p;
  const zone = calendar.zone();
  const range = rangeOf(a, zone);
  const accounts = accountsIn(p, ctx.space, a.account === undefined ? undefined : [a.account]);
  if (accounts.length === 0) return noAccount();
  const { got, unread } = await each(p, accounts, ctx, (x) => calendar.list(x, range, underOf(p, x, ctx)));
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
  const partly = got.flatMap(({ account, value }) =>
    value.failed.map((name) => `${name} of ${account.label}`),
  );
  return readAnswer(
    {
      ...{ now: nowText(ctx.clock.now(), zone), zone, events: facts },
      ...(found.length > events.length ? { more: found.length - events.length } : {}),
      ...(unread.length + partly.length === 0
        ? {}
        : {
            incomplete: [
              ...unread.map((u) => whyNot(p, u.account, u.error)),
              ...partly.map((name) => `${name} was not read whole`),
            ],
          }),
    },
    texts,
    readLabels(
      ctx.space,
      got.map(({ account }) => account.id),
    ),
  );
}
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
  const { dayStart = '09:00', dayEnd = '18:00', minMinutes = MINUTES } = a;
  if (dayEnd <= dayStart)
    throw new XinuError('invalid_argument', '`dayEnd` is not after `dayStart`', { field: 'dayEnd' });
  const accounts = accountsIn(p, ctx.space, a.accounts);
  if (accounts.length === 0) return noAccount();
  const { got, unread } = await each(p, accounts, ctx, (x) =>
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
    ...got.flatMap(({ account, value }) =>
      value.failed.map((n) => `${n} of ${account.label} was not read whole`),
    ),
    ...others.unknown.map((who) => `${who} does not let the owner see when they are busy`),
  ];
  const spans = (all: readonly TimeRange[]): JsonObject[] =>
    all.slice(0, MOST_SPANS).map((r) => ({
      ...{ when: spanText(r.start, r.end, zone), start: iso(r.start), end: iso(r.end) },
    }));
  return readAnswer(
    {
      ...{ now: nowText(ctx.clock.now(), zone), zone, hours: `${dayStart}–${dayEnd}` },
      ...{ busy: spans(busy), free: spans(free) },
      ...(Math.max(busy.length, free.length) > MOST_SPANS ? { note: 'only the first are listed' } : {}),
      // Whatever did not answer can be busy in any of the times that are listed as free.
      incomplete,
      ...(incomplete.length === 0 ? {} : { freeIsCertain: false }),
    },
    [],
    readLabels(
      ctx.space,
      got.map(({ account }) => account.id),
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
): Promise<{ busy: TimeRange[]; unknown: string[] }> {
  const people = who.map((x) =>
    x.includes('@') ? { name: x, addresses: [x] } : p.addressesOf(ctx.space, x),
  );
  if (people.length === 0) return { busy: [], unknown: [] };
  if (range.end - range.start > OTHERS_MS)
    throw new XinuError('invalid_argument', 'with others, look at two months at a time at the most', {
      field: 'to',
    });
  const all = [...new Set(people.flatMap((x) => x.addresses.map(handleOf)))];
  const known = new Map<string, TimeRange[]>();
  // What an account cannot say another one may, so nothing that fails here ends the question.
  const { got } = await each(p, accounts, ctx, (x) => p.calendar.busyOf(x, all, range, underOf(p, x, ctx)));
  for (const { value } of got)
    for (const [address, busy] of value) known.set(address, [...(known.get(address) ?? []), ...busy]);
  const isKnown = (x: { addresses: string[] }): boolean => x.addresses.some((h) => known.has(handleOf(h)));
  return {
    busy: [...known.values()].flat(),
    unknown: people.filter((x) => !isKnown(x)).map((x) => x.name),
  };
}
