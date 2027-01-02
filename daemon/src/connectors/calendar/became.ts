import { XinuError } from '../../errors.ts';
import type { CalendarInfo, FoundEvent } from './types.ts';

// The one place that says what became of a change (R-633). An event that is not where it was can be deleted, moved, not to
// be read, or never made. These are different answers, and only the service itself says the first one.

/** The service says itself that the event was deleted from this calendar. */
export class Gone extends XinuError {
  constructor() {
    super('not_found', 'this event was deleted');
  }
}
/** Something is there, and nobody here can say what. */
export class Unreadable extends XinuError {
  constructor(message = 'this event cannot be read') {
    super('provider_error', message);
  }
}
/** The event is there, and whoever called the meeting has called it off. */
export class CalledOff extends XinuError {
  readonly event: FoundEvent;
  constructor(event: FoundEvent) {
    super('not_found', 'this meeting was called off');
    this.event = event;
  }
}
/** The service has met this number of ours before, and does not take it for a second event. */
export class KnownNumber extends XinuError {
  constructor() {
    super('conflict', 'the service knows this number already');
  }
}
/** The event with this number was made and is nowhere any more, so the service takes the number for no other one. */
export class SpentNumber extends XinuError {
  constructor() {
    super('conflict', 'an earlier try has made this very event, and it was deleted since');
  }
}

/** What one calendar shows of an event. */
export type Shown =
  | { is: 'there'; event: FoundEvent }
  | { is: 'gone' }
  /** Nothing is here by this number, and the service does not say why. */
  | { is: 'absent' }
  | { is: 'unreadable' };

/** What a whole account shows of it. `unsearched`: the names of the calendars that nobody could look through. */
export type Whereabouts =
  | { is: 'there'; event: FoundEvent; calendar: CalendarInfo; isMoved: boolean }
  | { is: 'gone' | 'absent' | 'unreadable'; unsearched: string[] };

/** Google also says "gone" at the old calendar after a move. Only a complete search rules that out. */
export const isNowhere = (found: Whereabouts): boolean =>
  (found.is === 'gone' || found.is === 'absent') && found.unsearched.length === 0;

/** The look at one calendar. What is wrong with the way to the service is no answer, and is thrown. */
export async function shownBy(read: () => Promise<FoundEvent>): Promise<Shown> {
  try {
    return { is: 'there', event: await read() };
  } catch (e) {
    if (e instanceof CalledOff) return { is: 'there', event: e.event };
    if (e instanceof Gone) return { is: 'gone' };
    if (e instanceof Unreadable) return { is: 'unreadable' };
    if (e instanceof XinuError && e.code === 'not_found') return { is: 'absent' };
    throw e;
  }
}
/** An event out of what a service said. Null, and whatever is thrown on the way, is something that nobody can read. */
export function readable(read: () => FoundEvent | null): FoundEvent {
  let event: FoundEvent | null = null;
  try {
    event = read();
  } catch {
    // What was wrong with it is text of somebody else, and stands in no log.
  }
  if (event === null) throw new Unreadable();
  return event;
}

export interface Search {
  home: CalendarInfo;
  look: (cal: CalendarInfo, isHome: boolean) => Promise<Shown>;
  /** Every calendar that the account shows, once the first one has nothing. `all`: it has named all of them. */
  rest: () => Promise<{ calendars: readonly CalendarInfo[]; all: boolean }>;
  /** The owner has left it out, so nobody reads it and nobody knows what is in it. */
  isLeftOut: (cal: CalendarInfo) => boolean;
  /** What is wrong with one calendar alone, and not with the account. */
  isOnes: (e: unknown) => boolean;
  nameOf: (cal: CalendarInfo) => string;
}
/**
 * Looks where the event was, and then in every other calendar into which somebody can have put it. Also one that is only
 * to be read now can have taken it before.
 */
export async function lookEverywhere(s: Search): Promise<Whereabouts> {
  const here = await s.look(s.home, true);
  if (here.is === 'there') return { ...here, calendar: s.home, isMoved: false };
  const { calendars, all } = await s.rest();
  const unsearched = all ? [] : ['the calendars that the service did not list'];
  for (const calendar of calendars) {
    if (calendar.id === s.home.id) continue;
    if (s.isLeftOut(calendar)) {
      unsearched.push(s.nameOf(calendar));
      continue;
    }
    const found = await s.look(calendar, false).catch((e: unknown): Shown => {
      if (!s.isOnes(e)) throw e;
      return { is: 'unreadable' };
    });
    if (found.is === 'there') return { ...found, calendar, isMoved: true };
    // Into the calendar of somebody else, which the owner may only read, nobody has put it from here.
    if (found.is === 'unreadable' && (calendar.writable || calendar.person === undefined))
      unsearched.push(s.nameOf(calendar));
  }
  return { is: here.is, unsearched };
}
