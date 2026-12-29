import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { CalendarConnector, CalendarEvent } from '../../connectors/calendar/index.ts';
import type { Under } from '../../connectors/shared/account-work.ts';
import { parseHandle, sourceRef } from '../../connectors/shared/handles.ts';
import { localIn } from '../../connectors/calendar/time.ts';
import { MOST_CHARS, dayBounds } from './day.ts';
import type { FeedItem, Somebody, WikiFeed } from './types.ts';

const MOST_NAMES = 20;

const isHeld = (e: CalendarEvent): boolean => e.status !== 'cancelled' && e.myResponse !== 'declined';
/** Those who are on it beside the owner and have not said no. */
export const peopleOn = (e: CalendarEvent): Somebody[] =>
  e.attendees.flatMap((x) => {
    const handle = x.isMe === true || x.response === 'declined' ? null : parseHandle('email', x.address);
    return handle === null ? [] : [{ handle, name: x.name ?? null }];
  });
export const whenOf = (e: CalendarEvent, zone: string): string =>
  e.start.kind === 'all_day' ? e.start.date : localIn(e.startUtc, zone).replace('T', ', ');

/** An event that has ended, in one sentence of our own. What its notes say is somebody else's text and stands apart. */
export function eventText(e: CalendarEvent, zone: string): string {
  const names = e.attendees.filter((x) => x.isMe !== true).map((x) => x.name ?? x.address);
  const more = names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : '';
  const said = [
    `"${e.title}", ${whenOf(e, zone)}`,
    ...(names.length === 0 ? [] : [`with ${names.slice(0, MOST_NAMES).join(', ')}${more}`]),
    ...((e.location ?? '') === '' ? [] : [`at ${e.location ?? ''}`]),
  ].join(', ');
  const notes = (e.notes ?? '').trim();
  return [`${said}.`, ...(notes === '' ? [] : ['The notes of the event:', notes])]
    .join('\n')
    .slice(0, MOST_CHARS);
}

/** The calendar: what has ended, and of what is still to come nothing (rule 43). */
export function eventFeed(calendar: () => CalendarConnector): WikiFeed {
  const itemOf = (a: Account, e: CalendarEvent): FeedItem => ({
    item: e.id,
    ref: { item: e.id },
    // A whole day ends when the next one begins, and belongs to its own.
    ...{
      at: Math.max(e.startUtc, e.endUtc - 1),
      by: undefined,
      people: peopleOn(e),
      begins: false,
      said: e.title,
    },
    labels: {
      ...{ spaces: [a.space], private: true, untrusted: true },
      privateSources: [sourceRef(a.id, e.calendarId)],
    },
  });
  return {
    ...{ kind: 'event', wholeDays: true },
    accounts: (space) => calendar().accounts(space),
    async scan(a, day, under, { zone }) {
      const { from, to } = dayBounds(day, zone);
      const look = await calendar().list(a, { start: from, end: to }, { ...under, whose: 'mine' });
      const ended = look.events.filter((e) => e.endUtc > from && e.endUtc <= to && isHeld(e));
      return { items: ended.map((e) => itemOf(a, e)), isCut: !look.isWhole };
    },
    async read(a, s, under) {
      const id = s.ref?.item;
      if (id === undefined) return 'gone';
      try {
        const { event } = await calendar().get(a, id, under);
        return isHeld(event) ? { title: event.title, text: eventText(event, calendar().zone()) } : 'gone';
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return 'gone';
        throw e;
      }
    },
  };
}

const AHEAD_MS = 14 * 24 * 60 * 60_000;
/** The next event that `isAbout` knows, asked of every calendar of the space (rule 49). One that does not answer is left out. */
export async function nextEvent(
  calendar: CalendarConnector,
  space: string,
  now: number,
  isAbout: (e: CalendarEvent) => boolean,
  under: Under,
): Promise<string | null> {
  const looks = await Promise.allSettled(
    calendar
      .accounts(space)
      .map((a) => calendar.list(a, { start: now, end: now + AHEAD_MS }, { ...under, whose: 'mine' })),
  );
  const [next] = looks
    .flatMap((x) => (x.status === 'fulfilled' ? x.value.events : []))
    .filter((e) => e.startUtc >= now && isHeld(e) && isAbout(e))
    .sort((x, y) => x.startUtc - y.startUtc);
  return next === undefined ? null : `${whenOf(next, calendar.zone())}: ${next.title}`;
}
