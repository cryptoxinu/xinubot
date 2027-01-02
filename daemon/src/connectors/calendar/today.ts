import type { DigestItem } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Section } from '../../scheduler/brief.ts';
import { whenText } from '../../tools/calendar/words.ts';
import type { CalendarConnector, CalendarEvent } from './index.ts';
import { dayAfter, dayIn, midnightOf } from './time.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

const MOST = 12;
const MOST_NAMED = 4;

/** The events of the day for the morning card (rule 29). Code writes it, and no model reads it. */
export function todaySection(p: {
  calendar: CalendarConnector;
}): (space: string, now: number) => Promise<Section> {
  const { calendar } = p;
  return async (space, now) => {
    const zone = calendar.zone();
    const day = dayIn(now, zone);
    const range = { start: midnightOf(day, zone), end: midnightOf(dayAfter(day), zone) };
    const unread: string[] = [];
    const accounts = calendar.accounts(space);
    const all = await Promise.all(
      accounts.map(async (a: Account) => {
        try {
          const { events, failed, partly } = await calendar.list(a, range, { whose: 'mine' });
          unread.push(...failed, ...partly);
          return events;
        } catch {
          unread.push(a.label);
          return [];
        }
      }),
    );
    const events = all
      .flat()
      .filter((e) => e.status !== 'cancelled' && e.myResponse !== 'declined' && e.endUtc > now)
      .sort((x, y) => x.startUtc - y.startUtc || x.endUtc - y.endUtc);
    const shown = events.slice(0, MOST);
    const items = shown.map((e) => itemOf(e, zone, clashesOf(e, events)));
    const left = events.length - shown.length;
    if (left > 0) items.push(lineOf('more', `${left} more`, 'Ask for the whole day to see them.'));
    if (unread.length > 0)
      items.push(
        lineOf(
          'unread',
          'Not every calendar answered',
          `Not read whole: ${[...new Set(unread)].join(', ')}.`,
        ),
      );
    return { items, accounts: accounts.map((a) => a.id) };
  };
}

const lineOf = (id: string, title: string, summary: string): DigestItem => ({
  ...{ id: `today/${id}`, title, summary, source: { kind: 'calendar', ref: id } },
  ...{ asksOwner: false, actions: [] },
});
function itemOf(e: CalendarEvent, zone: string, clashes: readonly CalendarEvent[]): DigestItem {
  const others = e.attendees.filter((x) => x.isMe !== true).map((x) => x.name ?? x.address);
  const more = others.length - MOST_NAMED;
  const parts = [
    // The day is that of the card, so the time alone is said.
    whenText(e.start, e.end, zone).replace(/^\w{3} \d{4}-\d{2}-\d{2},? /, ''),
    ...(e.location === undefined ? [] : [e.location]),
    ...(others.length === 0
      ? []
      : [`with ${others.slice(0, MOST_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`]),
    ...(e.myResponse === 'none' ? ['not answered yet'] : []),
    ...clashes.map((x) => `at the same time as “${insideQuotes(x.title)}”`),
  ];
  return {
    ...lineOf(e.id, e.title.trim() === '' ? 'No title' : e.title, parts.join(' · ')),
    id: `today/${e.accountId}/${e.id}`,
  };
}
/** Others that take the owner's time while this one does. The same meeting in two calendars is no clash. */
function clashesOf(e: CalendarEvent, all: readonly CalendarEvent[]): CalendarEvent[] {
  const takesTime = (x: CalendarEvent): boolean => !x.isFree && x.start.kind === 'timed';
  if (!takesTime(e)) return [];
  return all.filter(
    (x) =>
      takesTime(x) &&
      x !== e &&
      x.startUtc < e.endUtc &&
      x.endUtc > e.startUtc &&
      !(x.title === e.title && x.startUtc === e.startUtc),
  );
}
