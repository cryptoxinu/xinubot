import type { CalendarEvent } from '../../connectors/calendar/index.ts';
import { sourceRef } from '../../connectors/shared/handles.ts';
import { clockTime, dayOf } from '../../engine/zone.ts';
import { registrable } from '../../trackers/domains.ts';
import { says } from '../text.ts';
import type { Candidate, Find } from '../types.ts';
import { MORNING, clockAt, dayWords, plusDays } from '../words.ts';
import { shownAs } from './read.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LEAST_OVERLAP = 5 * MINUTE;

export interface Placed {
  e: CalendarEvent;
  space: string;
  /** Somebody whom the owner never wrote to has put it there, and the owner has not answered them. */
  isStrange?: boolean;
}
export interface Clock {
  now: number;
  zone: string;
}
const nameOf = (e: CalendarEvent): string => (e.title.trim() === '' ? 'No title' : e.title.trim());
const seriesOf = (e: CalendarEvent): string => `${e.accountId}:${e.calendarId}:${e.seriesId ?? e.id}`;
const labelsOf = (space: string, all: readonly CalendarEvent[]): Candidate['labels'] => ({
  ...{ spaces: [space], private: true, untrusted: true },
  privateSources: all.map((e) => sourceRef(e.accountId, e.id)),
});
/** An invitation that waits for an answer. Anybody who knows an address can put one into a calendar. */
export const isOpenInvitation = (e: CalendarEvent): boolean =>
  !e.isMine && (e.myResponse === undefined ? othersIn(e).length > 0 : e.myResponse === 'none');
const hostOf = ({ e }: Placed): string =>
  shownAs({ handle: e.organiser ?? 'nobody who is named', name: null });
export const takesTime = (e: CalendarEvent): boolean =>
  !e.isFree && e.start.kind === 'timed' && e.status !== 'cancelled' && e.myResponse !== 'declined';

/** Two things of the owner at the same time. The same meeting in two calendars is none. */
export function conflictsIn(all: readonly Placed[], { now, zone }: Clock): Candidate[] {
  const busy = all
    .filter(({ e }) => takesTime(e) && e.endUtc > now)
    .sort((x, y) => x.e.startUtc - y.e.startUtc);
  const out: Candidate[] = [];
  for (const [n, a] of busy.entries())
    for (const b of busy.slice(n + 1)) {
      if (b.e.startUtc >= a.e.endUtc) break;
      const [from, to] = [b.e.startUtc, Math.min(a.e.endUtc, b.e.endUtc)];
      const isSame =
        a.e.startUtc === b.e.startUtc &&
        (nameOf(a.e) === nameOf(b.e) || (a.e.endUtc === b.e.endUtc && sameRef(a.e, b.e)));
      if (from <= now || to - from < LEAST_OVERLAP || isSame) continue;
      out.push(conflict(a, b, { from, zone, now }));
    }
  return out;
}
const sameRef = (a: CalendarEvent, b: CalendarEvent): boolean => a.ref !== undefined && a.ref === b.ref;
function conflict(a: Placed, b: Placed, o: { from: number; zone: string; now: number }): Candidate {
  // It is told in the space of the later one, and of the other space no more than that there is something.
  const { space } = b;
  const other = a.space === space ? `“${nameOf(a.e)}”` : 'something in your other space';
  const day = dayOf(o.from, o.zone).name;
  const seen = [b, ...(a.space === space ? [a] : [])].map((x) => x.e);
  const [strange] = [b, a].filter((x) => x.isStrange === true && x.space === space);
  const whose =
    strange === undefined
      ? ''
      : ` “${nameOf(strange.e).slice(0, 80)}” is an invitation from ${hostOf(strange)} that you have not answered.`;
  return {
    ...{ kind: 'conflict', space, key: [seriesOf(a.e), seriesOf(b.e)].sort().join('|') },
    alike: [seriesOf(a.e), seriesOf(b.e)].sort().join('|'),
    title: `“${nameOf(b.e)}” is at the same time as ${other}`.slice(0, 200),
    why: `Both take your time on ${dayWords(day, dayOf(o.now, o.zone).name)} at ${clockTime(o.from, o.zone)}. I change neither.${whose}`,
    ...{ clock: o.from, showsAt: o.now, endsAt: o.from },
    fields: {
      ...{ day, events: [eventKey(a), eventKey(b)] },
      ...(a.isStrange === true || b.isStrange === true ? { isStranger: true } : {}),
    },
    from: seen.map((e) => ({ kind: 'event', label: nameOf(e).slice(0, 200), accountId: e.accountId })),
    ...{ accountId: b.e.accountId, labels: labelsOf(space, seen) },
  };
}
export const eventKey = ({ e }: Pick<Placed, 'e'>): string => `${e.accountId}:${e.id}`;
/** Whether both are still there and still at the same time, in a look that was whole. */
export function isConflictLeft(f: Pick<Find, 'fields'>, all: readonly Placed[]): boolean {
  const [a, b] = (f.fields.events ?? []).map((key) => all.find((x) => eventKey(x) === key)?.e);
  return (
    a !== undefined &&
    b !== undefined &&
    takesTime(a) &&
    takesTime(b) &&
    a.startUtc < b.endUtc &&
    b.startUtc < a.endUtc
  );
}

const MOST_GUESTS = 20;
/** A meeting of the next day with somebody from outside, or with somebody whom the owner never wrote to. */
export function isToPrepare(e: CalendarEvent, own: ReadonlySet<string>, o: Clock): boolean {
  const others = othersIn(e);
  if (!takesTime(e) || e.startUtc <= o.now || e.startUtc > o.now + DAY) return false;
  if (others.length === 0 || others.length > MOST_GUESTS) return false;
  return others.some((x) => !own.has(domainOf(x.address)));
}
export const othersIn = (e: CalendarEvent): CalendarEvent['attendees'] =>
  e.attendees.filter((x) => x.isMe !== true);
export const domainOf = (address: string): string => {
  const host = address.split('@').at(-1) ?? '';
  return registrable(host) ?? host;
};
export function meetingOf(
  { e, space, isStrange }: Placed,
  { lines, isFirst, now, zone, sources }: Clock & { lines: string[]; isFirst: boolean; sources: string[] },
): Candidate {
  const others = othersIn(e).map((x) => shownAs({ handle: x.address, name: x.name ?? null }));
  const day = dayOf(e.startUtc, zone);
  const labels = labelsOf(space, [e]);
  return {
    ...{ kind: 'meeting', space, key: `${eventKey({ e })}:${e.startUtc}`, alike: seriesOf(e) },
    title: `${clockTime(e.startUtc, zone)}: ${nameOf(e)}`.slice(0, 200),
    why: isFirst
      ? `You have not written to ${others.slice(0, 2).join(' and ')} before.`.slice(0, 400)
      : 'People from outside are there.',
    ...{ clock: e.startUtc, showsAt: Math.max(now, clockAt(day.name, 6, zone)), endsAt: e.endUtc },
    fields: {
      day: day.name,
      lines: lines.slice(0, 12).map((l) => l.slice(0, 300)),
      events: [eventKey({ e })],
      ...(isFirst ? { isFirst } : {}),
      ...(isStrange === true ? { isStranger: true } : {}),
    },
    from: [{ kind: 'event', label: nameOf(e).slice(0, 200), accountId: e.accountId }],
    ...{
      accountId: e.accountId,
      labels: { ...labels, privateSources: [...labels.privateSources, ...sources] },
    },
  };
}

/** A whole day that is called a birthday. Told on the day, and a row three days before. */
export function birthdayOf({ e, space }: Placed, { zone }: Clock): Candidate | null {
  if (e.start.kind === 'timed' || e.status === 'cancelled' || !says('birthday', nameOf(e))) return null;
  // A whole day begins at the owner's midnight, so noon of it is that day in every zone.
  const day = dayOf(e.startUtc + DAY / 2, zone).name;
  const clock = clockAt(day, MORNING, zone);
  const who = nameOf(e);
  return {
    ...{ kind: 'birthday', space, key: `${who.toLowerCase()}:${day.slice(0, 4)}`, alike: who.toLowerCase() },
    ...{ title: who.slice(0, 200), why: `It stands in your calendar for ${dayWords(day, day)}.` },
    ...{
      clock,
      showsAt: clockAt(plusDays(day, -3), MORNING, zone),
      endsAt: clockAt(plusDays(day, 1), 0, zone),
    },
    fields: { who, day, yearly: true },
    from: [{ kind: 'event', label: who.slice(0, 200), accountId: e.accountId }],
    ...{ accountId: e.accountId, labels: labelsOf(space, [e]) },
  };
}
