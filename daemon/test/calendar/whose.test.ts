import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { CalendarInfo } from '../../src/connectors/calendar/index.ts';
import {
  type Standing,
  isCalledByOwner,
  isOwners,
  standingOf,
  whoseIs,
} from '../../src/connectors/calendar/whose.ts';
import { DANA, SERVICES, type ServiceName } from '../support/calendar-became.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Entry } from '../support/fake-calendar/index.ts';

// Whose a calendar is and who called a meeting (`whose.ts`): only what the service proves makes it the owner's, at every
// service alike (R-633).

const DAY = '2027-01-19';
const KIM = 'kim@firm.example';
const noon = { start: { at: `${DAY}T12:00`, zone: 'Europe/Vienna' } };
const day = { from: DAY, to: DAY };

test('calendar.whose: what nobody says is that of somebody unknown', () => {
  const said = { owner: '', isOnePersons: false };
  assert.deepEqual(whoseIs({ ...said, isOwners: true }), {});
  assert.deepEqual(whoseIs({ ...said, isOwners: null }), { ofNobodySaid: true });
  assert.deepEqual(whoseIs({ ...said, isOwners: false }), { owner: 'somebody else' });
  assert.deepEqual(whoseIs({ isOwners: false, owner: KIM, isOnePersons: true }), { owner: KIM, person: KIM });
  assert.deepEqual(
    [
      isCalledByOwner('owner', 3),
      isCalledByOwner('other', 0),
      isCalledByOwner(null, 0),
      isCalledByOwner(null, 1),
    ],
    [true, false, true, false],
  );
});

// -- Whose calendar

interface Place {
  /** The service says that it is the owner's own. */
  isOwn: boolean;
  /** Something new in it asks the owner first, for somebody else may see it or nobody can say who does. */
  asks: boolean;
}
const OWN: Place = { isOwn: true, asks: false };
const NOT: Place = { isOwn: false, asks: true };
/** One calendar of each kind at each service, all of them with the right to write there. */
const PLACES: readonly [name: string, of: Record<ServiceName, Place>][] = [
  ['Second', { google: OWN, microsoft: OWN, dav: OWN }],
  // Kim lets the owner change and manage it. At Google it has the address of Kim, and the owner the right of an `owner`.
  ['Kim', { google: NOT, microsoft: NOT, dav: NOT }],
  ['Club', { google: NOT, microsoft: NOT, dav: NOT }],
  // Who can see it Google says all the same, and nobody but the owner does.
  ['Nobody', { google: { isOwn: false, asks: false }, microsoft: NOT, dav: NOT }],
];
async function withPlaces(t: TestContext, p: ServiceName): Promise<{ x: CalendarTest; account: string }> {
  if (p === 'dav') {
    const { x, dav, connect } = await davStart(t);
    dav.calendar('Second', { sharedWith: [] });
    dav.calendar('Kim', { owner: KIM });
    dav.calendar('Club', { owner: KIM });
    dav.calendar('Nobody', { hidesOwner: true });
    return { x, account: await connect() };
  }
  const x = await calendarStart(t);
  const account = await x.link(p, sam);
  const book = x.book(sam);
  book.calendar({ name: 'Second' });
  book.calendar({ name: 'Kim', id: KIM, owner: KIM, seenBy: [{ address: KIM, role: 'owner' }] });
  book.calendar({ name: 'Club', owner: KIM, seenBy: [{ address: KIM, role: 'owner' }] });
  book.calendar({ name: 'Nobody', hidesOwner: true });
  return { x, account };
}
for (const p of SERVICES)
  test(`calendar.whose: a calendar is the owner’s by proof, and never by the right to change it: ${p}`, async (t) => {
    const { x, account } = await withPlaces(t, p);
    const { connector } = x.port('calendar');
    const { calendars, all } = await connector.calendars(x.account(account));
    assert.equal(all, true);
    const named = (name: string): CalendarInfo =>
      calendars.find((c) => c.name === name) ?? assert.fail(`there is no ${name}`);
    const range = { start: Date.parse(`${DAY}T00:00:00Z`), end: Date.parse(`${DAY}T23:00:00Z`) };
    const { names } = await connector.list(x.account(account), range, { whose: 'own' });
    for (const [name, of] of PLACES) {
      const { isOwn, asks } = of[p];
      assert.equal(isOwners(named(name)), isOwn, name);
      assert.equal([...names.values()].includes(name), isOwn, `what begins in ${name} starts work`);
      const w = await x.atWork();
      const c = await x.tool(w, 'create', {
        ...{ account, calendarId: named(name).id, title: `In ${name}`, start: { at: `${DAY}T09:00` } },
      });
      assert.equal(c.wait?.needs === 'approval', asks, `${name}: ${textOf(c)}`);
      await w.end();
    }
  });

test('calendar.whose: the meetings in the main calendar of a colleague are not the hours of the owner', async (t) => {
  const { x } = await withPlaces(t, 'google');
  x.book(sam).put({ title: 'Of Kim', calendar: KIM, ...noon });
  const free = factsOf(await x.alone('free_busy', day));
  assert.deepEqual([free['busy'], free['freeIsCertain']], [[], undefined]);
});

// -- Who called it

type Called = Partial<Pick<Entry, 'by' | 'guests' | 'more'>>;
const me = (answer: 'none' | 'accepted') => ({ address: sam.email, answer });
const dana = { address: DANA, answer: 'none' as const };
const MEETINGS: readonly [
  what: string,
  suite: Called,
  dav: readonly string[],
  of: Record<ServiceName, Standing>,
][] = [
  ['an hour of the owner', {}, [], { google: 'own', microsoft: 'own', dav: 'own' }],
  [
    'a meeting of the owner',
    { guests: [dana] },
    ['ORGANIZER:mailto:ME', `ATTENDEE:mailto:${DANA}`],
    { google: 'own', microsoft: 'own', dav: 'says_own' },
  ],
  [
    'a meeting that nobody says they called',
    { by: '', guests: [dana] },
    [`ATTENDEE:mailto:${DANA}`],
    { google: 'open', microsoft: 'open', dav: 'open' },
  ],
  [
    'an invitation',
    { by: DANA, guests: [me('none')] },
    [`ORGANIZER:mailto:${DANA}`, 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ME'],
    { google: 'open', microsoft: 'open', dav: 'open' },
  ],
  [
    'an invitation with a yes',
    { by: DANA, guests: [me('accepted')] },
    [`ORGANIZER:mailto:${DANA}`, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:ME'],
    { google: 'says_answered', microsoft: 'answered', dav: 'says_answered' },
  ],
];
for (const p of SERVICES)
  test(`calendar.whose: an event is the owner’s as far as the service vouches for it: ${p}`, async (t) => {
    let x: CalendarTest;
    let account: string;
    if (p === 'dav') {
      const d = await davStart(t);
      MEETINGS.forEach(([what, , lines], n) =>
        d.dav.put(d.home, `e${n}.ics`, [
          ...[`${VIENNA}${DAY.replaceAll('-', '')}T1${n}0000`, 'DURATION:PT1H', `SUMMARY:${what}`],
          ...lines.map((l) => l.replace('ME', d.dav.addresses[0] ?? '')),
        ]),
      );
      [x, account] = [d.x, await d.connect()];
    } else {
      x = await calendarStart(t);
      account = await x.link(p, sam);
      const book = x.book(sam);
      MEETINGS.forEach(([title, suite], n) =>
        book.put({ title, start: { at: `${DAY}T1${n}:00`, zone: 'Europe/Vienna' }, ...suite }),
      );
    }
    const { connector } = x.port('calendar');
    const range = { start: Date.parse(`${DAY}T00:00:00Z`), end: Date.parse(`${DAY}T23:00:00Z`) };
    const { events, vouches } = await connector.list(x.account(account), range, { whose: 'own' });
    assert.deepEqual(
      Object.fromEntries(events.map((e) => [e.title, standingOf(e, vouches)])),
      Object.fromEntries(MEETINGS.map(([what, , , of]) => [what, of[p]])),
    );
  });

test('calendar.whose: a list of guests that is left out or spoiled is not an empty one', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  x.book(sam).put({ title: 'Left out', by: '', ...noon, more: { attendeesOmitted: true } });
  x.book(sam).put({ title: 'Spoiled', by: '', ...noon, more: { attendees: [null] } });
  const { connector } = x.port('calendar');
  const range = { start: Date.parse(`${DAY}T00:00:00Z`), end: Date.parse(`${DAY}T23:00:00Z`) };
  const { events } = await connector.list(x.account(account), range);
  assert.deepEqual(
    events.map((e) => [e.isMine, e.attendeesKnown]),
    [
      [false, false],
      [false, false],
    ],
  );
});

// -- What was not named

test('calendar.whose: a new event goes into the usual calendar or a named one only when all of them are known', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  const book = x.book(sam);
  for (let n = 0; n < 12; n += 1) book.calendar({ name: `Calendar ${n}` });
  // The usual one comes last, on a page to which nobody gets.
  const [usual] = book.calendars.splice(0, 1);
  if (usual !== undefined) book.calendars.push(usual);
  book.page = 1;
  const first = book.calendars[0]?.id ?? '';
  const make = async (calendarId?: string) => {
    const c = await x.alone('create', {
      ...{ account, title: 'Gym', start: { at: `${DAY}T18:00` } },
      ...(calendarId === undefined ? {} : { calendarId }),
    });
    return textOf(c);
  };
  for (const said of [undefined, 'Calendar 0']) assert.match(await make(said), /did not list every calendar/);
  assert.equal(x.calendars.writes().length, 0);
  await make(first);
  assert.deepEqual(
    book.entries.map((e) => e.calendar),
    [first],
    'its number says which one is meant',
  );
});

test('calendar.whose: what one account cannot read of somebody, no other account makes up for', async (t) => {
  const x = await calendarStart(t);
  const mia = { ...sam, id: 'person-9', email: 'mia@home.example' };
  await x.link('google', sam);
  await x.link('microsoft', mia);
  x.book(sam).calendar({ name: 'Choir of Kim', role: 'reader', owner: KIM });
  x.book(mia).others.set(KIM, []);
  const ask = async (): Promise<JsonObject> => factsOf(await x.alone('free_busy', { ...day, with: [KIM] }));
  assert.equal((await ask())['freeIsCertain'], undefined);
  x.calendars.spoils = (one, body) => (/cal1.*events$/.test(one.path) ? { ...body, items: null } : body);
  const part = await ask();
  assert.deepEqual([part['free'], part['freeIsCertain']], [undefined, false]);
  assert.match(JSON.stringify(part['incomplete']), /whole time whether kim@firm\.example is busy/);
});

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.whose: busy times that nobody can read are not free ones: ${p}`, async (t) => {
    const x = await calendarStart(t);
    await x.link(p, sam);
    x.book(sam).others.set(KIM, []);
    const ask = async (): Promise<JsonObject> => factsOf(await x.alone('free_busy', { ...day, with: [KIM] }));
    assert.equal((await ask())['freeIsCertain'], undefined);
    for (const spoiled of [[null], ['x'], { a: 1 }]) {
      x.calendars.spoils = (one, body) => {
        if (!/(freeBusy|getSchedule)$/.test(one.path)) return body;
        return p === 'google'
          ? { calendars: { [KIM]: { busy: spoiled } } }
          : { value: [{ scheduleId: KIM, scheduleItems: spoiled }] };
      };
      assert.equal((await ask())['freeIsCertain'], false, JSON.stringify(spoiled));
    }
    x.calendars.spoils = null;
  });

test('calendar.whose: what the owner reads of a meeting names whoever is not known', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  x.book(sam).put({ title: 'Plans', by: '', guests: [dana], ...noon });
  const [e] = eventsOf(factsOf(await x.alone('list', day)));
  assert.equal(e?.['calledBy'], 'somebody else');
});
