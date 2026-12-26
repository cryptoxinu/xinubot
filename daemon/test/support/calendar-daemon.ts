import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import type { Tool } from '../../src/tools/types.ts';
import type { DaemonProcess } from './daemon-process.ts';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { type CalendarProvider, FakeCalendars } from './fake-calendar/index.ts';
import { type FixtureWeb, startFixtureWeb } from './fixture-web.ts';
import { connectPart, knowsWhose, mayConnect, signIn, signInsOf } from './mail-daemon.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const CHILD = join(import.meta.dirname, 'connections-child.ts');

export interface CalendarDaemon {
  d: WholeDaemon;
  web: FixtureWeb;
  auth: Record<CalendarProvider, FakeAuth>;
  calendars: FakeCalendars;
  /** Connects the calendar of this person, which may be changed from here, and gives its id. */
  calendar(provider: CalendarProvider, person: Person, space?: string): Promise<string>;
  /** The same for their address book. */
  book(provider: CalendarProvider, person: Person, space?: string): Promise<string>;
  /** The same installation in a process that can be killed. */
  asProcess: () => Promise<DaemonProcess>;
}
/** What the owner does on the phone to connect their calendar and to let it be changed from here. Gives its id. */
export async function connectCalendar(
  d: WholeDaemon,
  auth: Record<CalendarProvider, FakeAuth>,
  provider: CalendarProvider,
  person: Person,
  space = 'personal',
): Promise<string> {
  const { part } = await connectPart(d, auth[provider], `${provider}_calendar`, person, space);
  await knowsWhose(d, part);
  await signIn(d, auth[provider], person, part, { use: 'read_write' });
  return part;
}
/** The daemon as it ships, with made-up people whose calendars and address books lie at a stand-in for the two services. */
export async function calendarDaemon(
  t: TestContext,
  turns: (seen: Seen) => Turn | undefined,
  o: { spaces?: string[]; zone: string; tools?: Tool[]; rules?: () => void },
): Promise<CalendarDaemon> {
  const web = await startFixtureWeb(t);
  const auth = signInsOf(web);
  const calendars = new FakeCalendars(web, systemClock, auth);
  const d = await wholeDaemon(t, turns, {
    ...{ web, tools: o.tools ?? [] },
    rules() {
      mayConnect();
      o.rules?.();
    },
    ...(o.spaces === undefined ? {} : { spaces: o.spaces }),
  });
  for (const name of ['connections', 'calendar-contacts'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([o.zone]));
  const book: CalendarDaemon['book'] = async (provider, person, space = 'personal') => {
    const { part } = await connectPart(d, auth[provider], `${provider}_contacts`, person, space);
    await knowsWhose(d, part);
    return part;
  };
  const asProcess = (): Promise<DaemonProcess> => {
    const { names, places } = web.net;
    const there = { names: [...names], places: [...places], ca: web.ca, real: true };
    d.phone.drop();
    return d.asProcess({ XINU_WEB: JSON.stringify(there) }, CHILD);
  };
  return { d, web, auth, calendars, calendar: (...who) => connectCalendar(d, auth, ...who), book, asProcess };
}
