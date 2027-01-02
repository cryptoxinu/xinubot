import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { CalendarEvent } from '../../src/connectors/calendar/index.ts';
import type { ServiceName } from './calendar-became.ts';
import { type CalendarTest, calendarStart } from './calendar-start.ts';
import { davStart } from './dav-start.ts';
import { sam } from './fake-auth/profiles.ts';
import * as google from './fake-calendar/google.ts';
import * as graph from './fake-calendar/graph.ts';
import type { Repeats, When } from './fake-calendar/book.ts';
import { inTime } from './mcp-start.ts';

// One calendar service of each kind with the same handles, for what each of them says of the time of an event.

const DAY_MS = 24 * 60 * 60_000;
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
/** The calendar of a second home. Its whole days begin there. */
export const FAR = 'Pacific/Auckland';

/** An event of the owner's own. `from` and `to`: a day, or a day and an hour in Vienna. */
export interface Timed {
  title: string;
  from: string;
  to: string;
  /** Both of its times are so many seconds later than that. */
  seconds?: number;
  /** As a file of iCalendar says it. The others know only from when to when it is. */
  lasts?: string;
  /** It lies in the calendar of the second home. */
  isFar?: true;
  rule?: string;
  /** A day that was taken out of the series, at the hour of the others. */
  without?: string;
}
export interface ClockSide {
  x: CalendarTest;
  account: string;
  put: (e: Timed) => void;
  /** As the connector says it, and of a series the one that is nearest to this day. */
  find: (title: string, day: string) => Promise<CalendarEvent>;
  /** When those of this name begin that lie within a few days of this one. */
  starts: (title: string, day: string) => Promise<string[]>;
  /** The event itself by its own id, or the series by that of the series. */
  byId: (id: string) => Promise<CalendarEvent>;
  /** When it begins as the service has it, to the second. */
  held: (title: string) => string;
  writes: () => number;
}

export async function clockSide(t: TestContext, p: ServiceName): Promise<ClockSide> {
  return p === 'dav' ? davSide(t) : suiteSide(t, p);
}
const iso = (at: number): string => new Date(at).toISOString().slice(0, 19);

function reading(x: CalendarTest, account: string): Pick<ClockSide, 'find' | 'starts' | 'byId'> {
  const { connector } = x.port('calendar');
  const near = async (title: string, day: string): Promise<CalendarEvent[]> => {
    const noon = Date.parse(`${day}T12:00Z`);
    const range = { start: noon - 4 * DAY_MS, end: noon + 16 * DAY_MS };
    const { events, isWhole } = await inTime(x, connector.list(x.account(account), range, { isExact: true }));
    assert.ok(isWhole, 'the calendars are read whole');
    return events.filter((e) => e.title === title);
  };
  return {
    async find(title, day) {
      const by = (e: CalendarEvent): number => Math.abs(e.startUtc - Date.parse(`${day}T12:00Z`));
      const all = (await near(title, day)).sort((a, b) => by(a) - by(b));
      return all[0] ?? assert.fail(`there is no ${title} near ${day}`);
    },
    starts: async (title, day) => (await near(title, day)).map((e) => iso(e.startUtc).slice(0, 16)),
    async byId(id) {
      const e = (await inTime(x, connector.each(x.account(account), [id]))).get(id);
      return e === undefined || typeof e === 'string' ? assert.fail(`${id} is ${e ?? 'not there'}`) : e;
    },
  };
}

function repeatsBy(p: 'google' | 'microsoft', e: Timed): { repeats?: Repeats } {
  if (e.rule === undefined) return {};
  const taken = `EXDATE;TZID=Europe/Vienna:${compact(e.without ?? '')}`;
  const said = google.repeatsIn([`RRULE:${e.rule}`, ...(e.without === undefined ? [] : [taken])]);
  if (said === null) return assert.fail(`the stand-in does not know ${e.rule}`);
  if (p === 'google') return { repeats: said };
  const date = Temporal.PlainDate.from(e.from.slice(0, 10));
  const days = said.days.length === 0 ? [date.dayOfWeek] : said.days;
  const isWeek = said.every === 'week';
  const rule: JsonObject = {
    pattern: {
      ...{ type: isWeek ? 'weekly' : 'daily', interval: said.interval },
      ...(isWeek ? { daysOfWeek: days.map((d) => DAYS[d - 1] ?? 'monday') } : {}),
    },
    range: {
      startDate: date.toString(),
      ...(said.count === undefined
        ? { type: 'noEnd' }
        : { type: 'numbered', numberOfOccurrences: said.count }),
    },
  };
  return { repeats: graph.repeatsIn(rule) ?? assert.fail('the stand-in does not know it') };
}

async function suiteSide(t: TestContext, p: 'google' | 'microsoft'): Promise<ClockSide> {
  const x = await calendarStart(t);
  const account = await x.link(p, sam);
  const book = x.book(sam);
  const far = book.calendar({ name: 'Second home', zone: FAR });
  const when = (text: string, seconds: number): When => {
    if (!text.includes('T')) return { date: text };
    const zone = 'Europe/Vienna';
    const at = Temporal.PlainDateTime.from(text).toZonedDateTime(zone).epochMilliseconds;
    return { at: text, zone, ...(seconds === 0 ? {} : { moment: at + seconds * 1000 }) };
  };
  return {
    ...{ x, account, ...reading(x, account) },
    put(e) {
      const [start, end] = [when(e.from, e.seconds ?? 0), when(e.to, e.seconds ?? 0)];
      const place = e.isFar === true ? { calendar: far.id } : {};
      book.put({ ...{ title: e.title, start, end }, ...place, ...repeatsBy(p, e) });
    },
    held(title) {
      const e = book.entries.find((one) => one.title === title) ?? assert.fail(`there is no ${title}`);
      return iso(book.shown(e).startsAt);
    },
    writes: () => x.calendars.writes().length,
  };
}

const compact = (text: string): string => `${text.replaceAll(/[-:]/g, '')}00`;
async function davSide(t: TestContext): Promise<ClockSide> {
  const { x, dav, home, connect } = await davStart(t);
  const far = dav.calendar('Second-home', { sharedWith: [], zone: FAR });
  const account = await connect();
  const line = (name: string, text: string, seconds: number): string => {
    if (!text.includes('T')) return `${name};VALUE=DATE:${text.replaceAll('-', '')}`;
    const at = compact(text).slice(0, -2);
    return `${name};TZID=Europe/Vienna:${at}${String(seconds).padStart(2, '0')}`;
  };
  return {
    ...{ x, account, ...reading(x, account) },
    put(e) {
      const seconds = e.seconds ?? 0;
      dav.put(e.isFar === true ? far : home, `${e.title.toLowerCase()}.ics`, [
        ...[`SUMMARY:${e.title}`, line('DTSTART', e.from, seconds)],
        e.lasts === undefined ? line('DTEND', e.to, seconds) : `DURATION:${e.lasts}`,
        ...(e.rule === undefined ? [] : [`RRULE:${e.rule}`]),
        ...(e.without === undefined ? [] : [line('EXDATE', e.without, seconds)]),
      ]);
    },
    held(title) {
      const files = [...home.files.values(), ...far.files.values()];
      const body = files.find((f) => f.body.includes(`\r\nSUMMARY:${title}\r\n`))?.body ?? '';
      const [, y, m, d, hh, mm, ss] =
        /DTSTART;TZID=Europe\/Vienna:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(body) ?? [];
      const wall = Temporal.PlainDateTime.from(`${y}-${m}-${d}T${hh}:${mm}:${ss}`);
      return iso(wall.toZonedDateTime('Europe/Vienna').epochMilliseconds);
    },
    writes: () => dav.writes().length,
  };
}
