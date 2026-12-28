import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MandateOffer, Subject } from '@xinu/proto';
import { eventId } from '../../src/connectors/calendar/index.ts';
import type { Store } from '../../src/store/index.ts';
import { mandateTool } from '../../src/tools/mandate/mandate.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Entry } from '../support/fake-calendar/index.ts';
import { inTime } from '../support/mcp-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { manifestOf, manifests, onRow, turnOn, wireAccess } from '../support/full-access.ts';

// What the owner agreed to is what happens: the event, its calendar, those who see it, the version, how much of a series
// and the way back are one thing, looked at for the card and again right before the act (R-608).

const PROVIDERS = ['google', 'microsoft'] as const;
type Provider = (typeof PROVIDERS)[number];
const both = (name: string, fn: (x: CalendarTest, id: string, p: Provider) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await calendarStart(t);
      await fn(x, await x.link(p, sam), p);
    });
};
const DAY = '2027-01-19';
const ZONE = 'Europe/Vienna';
const [DANA, KIM, LEE] = ['dana@firm.example', 'kim@firm.example', 'lee@firm.example'];
const at = (time: string, day = DAY) => ({ at: `${day}T${time}`, zone: ZONE });
const guests = (...all: string[]): Entry['guests'] => all.map((address) => ({ address, answer: 'accepted' }));
/** As the service writes the id of a calendar. */
const placeOf = (p: Provider, id: string): string => (p === 'google' ? id : id.replaceAll('@', '='));

type Said = Awaited<ReturnType<CalendarTest['tool']>>;
const asks = (c: Said): boolean => c.wait?.needs === 'approval';
const isDone = (c: Said): boolean => !asks(c) && !c.isError && factsOf(c)['done'] !== undefined;
const rulesOf = (x: CalendarTest, c: Said): string[] => x.actionOf(c).decision.rules.map((r) => r.ruleId);
const floorsOf = (x: CalendarTest, c: Said): string[] =>
  rulesOf(x, c)
    .filter((r) => r.startsWith('floor.'))
    .sort();
async function named(x: CalendarTest, w: AtWork, title: string, day = DAY): Promise<JsonObject> {
  const all = eventsOf(factsOf(await x.tool(w, 'list', { from: day, to: day })));
  const e = all.find((one) => one['title'] === title) ?? assert.fail(`there is no ${title}`);
  return { account: e['account'] as string, eventId: e['id'] as string, version: e['version'] as string };
}
const make = (x: CalendarTest, w: AtWork, title: string, more: JsonObject = {}): Promise<Said> =>
  x.tool(w, 'create', { title, start: { at: `${DAY}T18:00` }, ...more });
const deny = async (x: CalendarTest, w: AtWork, c: Said): Promise<void> =>
  void (await x.answer(w, c, 'deny'));
const live = (x: CalendarTest, title: string): number =>
  x
    .book(sam)
    .calendars.flatMap((c) => x.book(sam).between(c.id, 0, 9e15, (e, was) => `${e.id}-${was}`))
    .filter((e) => e.title === title).length;

both('calendar.one_of_series, the id of a whole series never stands for one of it', async (x, _, p) => {
  const w = await x.atWork();
  const c = await make(x, w, 'Run', { recurrence: 'FREQ=DAILY;COUNT=15' });
  assert.deepEqual([asks(c), floorsOf(x, c)], [true, ['floor.whole_series']]);
  const made = await x.answer(w, c);
  const { id, version, account } = factsOf(made)['event'] as Record<string, string>;
  const series = { account: account ?? '', eventId: id ?? '', version: version ?? '', scope: 'this' };
  for (const [op, more] of [
    ['delete', {}],
    ['update', { changes: { title: 'Walk' } }],
  ] as const)
    assert.match(textOf(await x.tool(w, op, { ...series, ...more })), /the id of the whole series/, op);
  assert.equal(live(x, 'Run'), 15);
  // One that a look has named is that one alone.
  const one = await x.tool(w, 'delete', { ...(await named(x, w, 'Run', '2027-01-22')), scope: 'this' });
  // At Microsoft no program can bring one of a series back, so the owner is asked.
  assert.deepEqual(p === 'google' ? [] : ['floor.no_way_back'], floorsOf(x, one));
  assert.ok(isDone(p === 'google' ? one : await x.answer(w, one)), textOf(one));
  assert.equal(live(x, 'Run'), 14);
  await w.end();
});

both('calendar.one_of_series, an answer to one of a series needs that one', async (x, account, p) => {
  const e = x.book(sam).put({
    ...{ title: 'Standup', start: at('09:00'), by: DANA, guests: [{ address: sam.email, answer: 'none' }] },
    repeats: { every: 'day', interval: 1, days: [], count: 5, said: ['RRULE:FREQ=DAILY;COUNT=5'] },
  });
  const w = await x.atWork();
  const c = await x.tool(w, 'respond', {
    ...{ account, eventId: eventId(placeOf(p, sam.email), e.id), scope: 'this', response: 'declined' },
  });
  assert.match(textOf(c), /the id of the whole series/);
  assert.equal(x.calendars.writes().length, 0);
  await w.end();
});

both(
  'calendar.own_place, an event is reached through its own calendar and no other',
  async (x, account, p) => {
    const book = x.book(sam);
    const team = book.calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
    const repeats = {
      every: 'day',
      interval: 1,
      days: [],
      count: 3,
      said: ['RRULE:FREQ=DAILY;COUNT=3'],
    } as const;
    const shared = [
      book.put({ title: 'Plan', calendar: team.id, start: at('10:00') }),
      book.put({ title: 'Runs', calendar: team.id, start: at('11:00'), repeats: { ...repeats, days: [] } }),
      book.put({
        title: 'Lunch',
        calendar: team.id,
        start: at('12:00'),
        by: DANA,
        guests: guests(sam.email),
      }),
    ];
    for (const e of shared) {
      // The mark of the private calendar before the id of an event in the shared one.
      const wrong = { account, eventId: eventId(placeOf(p, sam.email), e.id) };
      for (const [op, more] of [
        ['update', { version: 'any', scope: 'all', changes: { title: 'Mine' } }],
        ['delete', { version: 'any', scope: 'all' }],
        ['respond', { response: 'declined', scope: 'all' }],
      ] as const)
        assert.match(textOf(await x.alone(op, { ...wrong, ...more })), /there is no such event/, op);
    }
    assert.deepEqual([x.calendars.writes().length, book.mails.length], [0, 0]);
  },
);

both('calendar.answer_time, the answer is for the meeting as the owner saw it', async (x, _, p) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Lunch', start: at('12:00'), by: DANA, guests: guests(sam.email) });
  const w = await x.atWork();
  const { account = '', eventId: id = '' } = await named(x, w, 'Lunch');
  const ask = (): Promise<Said> => x.tool(w, 'respond', { account, eventId: id, response: 'declined' });
  const move = (hour: string): void =>
    void book.change(book.shown(e), { start: at(`${hour}:00`), end: at(`${hour}:30`) });

  // It is moved right after the look that comes before the answer: nobody hears a word where the service can hold it.
  const c = await ask();
  let isMoved = false;
  x.calendars.before = (one) => {
    if (!isMoved && one.method !== 'GET') {
      isMoved = true;
      move('07');
    }
    return Promise.resolve();
  };
  const said = await x.answer(w, c);
  x.calendars.before = () => Promise.resolve();
  if (p === 'google') {
    assert.match(textOf(said), /was changed since it was read.*Nothing was changed/);
    assert.deepEqual([e.guests[0]?.answer, book.mails.length], ['accepted', 0]);
  } else {
    // Microsoft takes no condition with an answer. So it is said for which time it was, and where the meeting is now.
    const facts = factsOf(said);
    assert.match(facts['answeredFor'] as string, /12:00–13:00/);
    assert.match(facts['movedTo'] as string, /07:00–07:30/);
    assert.equal((x.actionOf(c).receipt?.ref['start'] as { at: string }).at, `${DAY}T12:00`);
  }

  // It is moved between the yes and the look: that is a conflict everywhere.
  const mails = book.mails.length;
  const again = await ask();
  move('16');
  assert.match(textOf(await x.answer(w, again)), /was changed since it was read/);
  assert.equal(book.mails.length, mails);
  await w.end();
});

/** Full access for the changes of the owner's own calendar, as this build asks for it. */
const ACCESS = manifestOf(1, ...['create', 'update', 'delete'].map((o) => onRow(`calendar.${o}`, 'own')));
const withAccess = (t: TestContext): Promise<CalendarTest> =>
  calendarStart(t, { wire: (h) => wireAccess(h, manifests(ACCESS), []) });

for (const p of PROVIDERS)
  test(`calendar.answer_signed, no mode and no permission gives an answer to an invitation: ${p}`, async (t) => {
    const x = await withAccess(t);
    const account = await x.link(p, sam);
    x.known(account, DANA);
    x.book(sam).put({ title: 'Lunch', start: at('12:00'), by: DANA, guests: guests(sam.email) });
    turnOn(x, ['known', 'group'], ACCESS);
    x.grant({
      ...{ tool: 'calendar', operation: 'respond', covers: ['invitation'], coversTainted: true },
      subject: { kind: 'recipients', account, handles: [DANA] },
    });
    for (const mode of ['ask', 'run_everything'] as const) {
      const w = await x.atWork({ mode });
      const { eventId: id = '' } = await named(x, w, 'Lunch');
      const c = await x.tool(w, 'respond', { account, eventId: id, response: 'accepted' });
      assert.ok(asks(c), textOf(c));
      const { decision } = x.actionOf(c);
      assert.deepEqual([decision.floor, decision.choices], [true, ['once', 'deny']]);
      assert.deepEqual(floorsOf(x, c), ['floor.answers_invitation']);
      await deny(x, w, c);
      await w.end();
    }
    assert.equal(x.calendars.writes().length, 0);
  });

both(
  'calendar.permission, "Always" is for this calendar and for those who saw it then',
  async (x, account, p) => {
    const book = x.book(sam);
    const [a, b] = ['Team', 'Club'].map((name) =>
      book.calendar({ name, seenBy: [{ address: KIM, role: 'reader' }] }),
    );
    if (a === undefined || b === undefined) return assert.fail();
    let w = await x.atWork();
    let n = 0;
    // Each in a chat of its own: what was read from a calendar in one is private there, and that is another question.
    const into = async (calendarId: string): Promise<Said> => {
      await w.end();
      w = await x.atWork();
      return make(x, w, `Event ${(n += 1)}`, { calendarId });
    };
    const first = await into('Team');
    assert.deepEqual(floorsOf(x, first), ['floor.shared_calendar']);
    assert.deepEqual(x.actionOf(first).decision.choices, ['once', 'always', 'deny']);
    assert.deepEqual(x.actionOf(first).facts.subject, {
      ...{ kind: 'calendar', account, calendar: placeOf(p, a.id), name: 'Team' },
      ...{ audience: 'shared', readers: [KIM] },
    } satisfies Subject);
    assert.ok(isDone(await x.answer(w, first, 'always')));
    assert.ok(isDone(await into('Team')), 'the owner has said so');

    const elsewhere = await into('Club');
    assert.ok(asks(elsewhere), 'another calendar is another question');
    await deny(x, w, elsewhere);
    a.seenBy.push({ address: LEE, role: 'reader' });
    const wider = await into('Team');
    assert.ok(asks(wider), 'somebody came to it since');
    await deny(x, w, wider);
    a.seenBy.length = 0;
    assert.ok(isDone(await into('Team')), 'fewer see it than then');
    a.seenBy.push({ address: KIM, role: p === 'google' ? 'freeBusyReader' : 'freeBusyRead' });
    assert.ok(isDone(await into('Team')), 'and one who saw all of it may see less');
    await w.end();
  },
);

both('calendar.permission, somebody who comes to the calendar after the yes is asked about', async (x) => {
  const book = x.book(sam);
  const team = book.calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
  const w = await x.atWork();
  const c = await make(x, w, 'Plan', { calendarId: 'Team' });
  x.decide(x.actionOf(c).id, 'once');
  team.seenBy.push({ address: LEE, role: 'reader' });
  const said = await x.goOn(w, c, 'decision');
  // The changed audience invalidates the original approval before a write.
  assert.match(textOf(said), /others can see this calendar/);
  assert.equal(x.calendars.writes().length, 0);
  const anew = await make(x, w, 'Plan', { calendarId: 'Team' });
  assert.ok(asks(anew), textOf(anew));
  assert.deepEqual((x.actionOf(anew).facts.subject as { readers?: string[] }).readers, [KIM, LEE]);
  for (const who of [KIM, LEE]) assert.ok((await x.shownFor(anew)).includes(who), who);
  assert.ok(isDone(await x.answer(w, anew)));
  assert.deepEqual([x.calendars.writes().length, live(x, 'Plan')], [1, 1]);
  await w.end();

  // And right before the write, when everybody has judged already.
  const w2 = await x.atWork();
  const late = await make(x, w2, 'Plan 2', { calendarId: 'Team' });
  assert.ok(asks(late));
  let looks = 0;
  x.calendars.after = (one) => {
    if (/acl$|calendarPermissions$/.test(one.path) && ++looks === 1)
      team.seenBy.push({ address: DANA, role: 'reader' });
    return Promise.resolve();
  };
  const met = await x.answer(w2, late);
  x.calendars.after = () => Promise.resolve();
  // Then it is the last look before the write that stops it, and the call has to be made again.
  assert.match(textOf(met), /others can see this calendar/);
  assert.ok(looks > 0 && x.calendars.writes().length === 1);
  const last = await make(x, w2, 'Plan 2', { calendarId: 'Team' });
  assert.match(await x.shownFor(last), new RegExp(DANA));
  assert.ok(isDone(await x.answer(w2, last)));
  assert.equal(x.calendars.writes().length, 2);
  await w2.end();
});

both(
  'calendar.permission, an answer is given in a calendar that nobody else has come to since',
  async (x) => {
    const book = x.book(sam);
    book.put({ title: 'Lunch', start: at('12:00'), by: DANA, guests: guests(sam.email) });
    const w = await x.atWork();
    const { account = '', eventId: id = '' } = await named(x, w, 'Lunch');
    const ask = (): Promise<Said> => x.tool(w, 'respond', { account, eventId: id, response: 'declined' });
    const c = await ask();
    book.calendars[0]?.seenBy.push({ address: KIM, role: 'reader' });
    assert.match(textOf(await x.answer(w, c)), /others can see this calendar/);
    assert.deepEqual([x.calendars.writes().length, book.mails.length], [0, 0]);
    const again = await ask();
    assert.ok(isDone(await x.answer(w, again)), 'the owner was asked with those who see it now');
    assert.deepEqual([x.calendars.writes().length, book.mails.length], [1, 1]);
    await w.end();
  },
);

both(
  'calendar.permission, where nobody says who sees a calendar only this once is offered',
  async (x, account, p) => {
    const book = x.book(sam);
    const theirs = book.calendar({ name: 'Theirs', role: 'writer', owner: KIM });
    book.calendar({ name: 'Silent' });
    // Nobody says it of this one either.
    const list = p === 'google' ? /cal2.*acl$/ : /cal2.*calendarPermissions$/;
    x.calendars.refuse({ status: 403, body: '{}' }, { times: 50, when: list });
    const w = await x.atWork();
    for (const name of ['Theirs', 'Silent']) {
      const c = await make(x, w, `In ${name}`, { calendarId: name });
      assert.ok(asks(c), textOf(c));
      assert.deepEqual(floorsOf(x, c), ['floor.shared_calendar']);
      assert.deepEqual(x.actionOf(c).decision.choices, ['once', 'deny'], name);
      assert.equal(x.actionOf(c).facts.subject, null);
      assert.ok(isDone(await x.answer(w, c)), name);
    }
    // One of an earlier day holds no more either.
    x.grant({
      ...{ tool: 'calendar', operation: 'create', covers: ['shared_calendar'] },
      subject: {
        ...{ kind: 'calendar', account },
        ...{ calendar: placeOf(p, theirs.id), name: 'Theirs', audience: 'unknown', readers: [KIM] },
      },
    });
    const c = await make(x, w, 'Later', { calendarId: 'Theirs' });
    assert.ok(asks(c), textOf(c));
    await deny(x, w, c);
    await w.end();
  },
);

both(
  'calendar.no_way_back, a permission for the people in it does not cover what nobody can bring back',
  async (x, account, p) => {
    x.known(account, DANA);
    for (const operation of ['update', 'delete'])
      x.grant({
        ...{ tool: 'calendar', operation, covers: ['invitation'] },
        ...{ coversTainted: true, coversDisclosure: true },
        subject: { kind: 'recipients', account, handles: [DANA] },
      });
    x.book(sam).put({ title: 'Talk', notes: 'As agreed', start: at('10:00'), guests: guests(DANA) });
    const w = await x.atWork({ mode: 'run_everything' });
    const change = async (changes: JsonObject): Promise<Said> =>
      x.tool(w, 'update', { ...(await named(x, w, 'Talk')), changes });
    // What the permission is for goes by it.
    const place = await change({ location: 'Room 9' });
    assert.ok(isDone(place), textOf(place));
    const calls = [
      async () => x.tool(w, 'delete', await named(x, w, 'Talk')),
      // The text of a meeting at Microsoft has a form there that a new text would lose.
      ...(p === 'microsoft' ? [() => change({ notes: 'Otherwise' })] : []),
    ];
    for (const call of calls) {
      const c = await call();
      assert.ok(asks(c), textOf(c));
      assert.deepEqual(floorsOf(x, c), ['floor.invitation', 'floor.no_way_back']);
      assert.deepEqual(x.actionOf(c).decision.choices, ['once', 'deny']);
      await deny(x, w, c);
    }
    assert.equal(x.calendars.writes().length, 1);
    await w.end();
  },
);

both(
  'calendar.hidden_people, a permission for people covers nobody whom the service hides',
  async (x, account, p) => {
    x.known(account, DANA);
    x.grant({
      ...{ tool: 'calendar', operation: 'update', covers: ['invitation'] },
      ...{ coversTainted: true, coversDisclosure: true },
      subject: { kind: 'recipients', account, handles: [DANA] },
    });
    const nobody = { type: 'required', status: { response: 'none' }, emailAddress: { name: 'Somebody' } };
    const dana = { ...nobody, emailAddress: { name: 'Dana', address: DANA } };
    const more: JsonObject = p === 'google' ? { attendeesOmitted: true } : { attendees: [dana, nobody] };
    x.book(sam).put({ title: 'Talk', start: at('10:00'), guests: guests(DANA), more });
    const w = await x.atWork({ mode: 'run_everything' });
    const c = await x.tool(w, 'update', { ...(await named(x, w, 'Talk')), changes: { title: 'Speech' } });
    assert.ok(asks(c), textOf(c));
    assert.deepEqual(floorsOf(x, c), ['floor.hidden_people', 'floor.invitation']);
    assert.deepEqual(x.actionOf(c).decision.choices, ['once', 'deny']);
    assert.equal(x.calendars.writes().length, 0);
    await deny(x, w, c);
    await w.end();
  },
);

both('calendar.permission, work that nobody attends writes only where the owner allowed it', async (x) => {
  const alone = { attended: 0, source: 'automation' };
  const w = await x.atWork(alone);
  const c = await make(x, w, 'Log 1');
  assert.ok(asks(c), textOf(c));
  assert.ok(x.actionOf(c).decision.choices.includes('always'));
  assert.ok(isDone(await x.answer(w, c, 'always')));
  assert.ok(isDone(await make(x, w, 'Log 2')));
  assert.equal(x.changes().length, 2, 'and the owner can take each of them back');
  x.book(sam).calendars[0]?.seenBy.push({ address: KIM, role: 'reader' });
  assert.ok(asks(await make(x, w, 'Log 3')), 'it was allowed as long as nobody else sees it');
  await w.end();
});

test('calendar.limits, five for one request with everybody who helps, and twenty a day', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  let n = 0;
  const go = async (w: AtWork): Promise<boolean> => isDone(await make(x, w, `Event ${(n += 1)}`));
  const first = await x.atWork();
  for (let i = 0; i < 3; i += 1) assert.ok(await go(first));
  const helper = await x.atWork({ root_id: first.run.id, parent_id: first.run.id });
  assert.deepEqual([await go(helper), await go(helper)], [true, true]);
  const sixth = await make(x, helper, 'Sixth');
  assert.ok(asks(sixth));
  assert.ok(rulesOf(x, sixth).includes('calendar.many'), rulesOf(x, sixth).join());
  await deny(x, helper, sixth);
  await helper.end();
  await first.end();
  for (let r = 0; r < 3; r += 1) {
    const w = await x.atWork();
    for (let i = 0; i < 5; i += 1) assert.ok(await go(w), `${r} ${i}`);
    await w.end();
  }
  const w = await x.atWork();
  const over = await make(x, w, 'The twenty-first');
  assert.ok(asks(over));
  await deny(x, w, over);
  await w.end();
  assert.equal(x.calendars.writes().length, 20);
  // The day of the owner ends at their midnight.
  await x.clock.advance(15 * 60 * 60_000 + 60_000);
  const next = await x.atWork();
  assert.ok(await go(next));
  await next.end();
});

test('calendar.limits, two runs at the same moment have one last change between them', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  for (let r = 0; r < 4; r += 1) {
    const w = await x.atWork();
    for (let i = 0; i < (r === 3 ? 4 : 5); i += 1) assert.ok(isDone(await make(x, w, `Event ${r} ${i}`)));
    await w.end();
  }
  const [a, b] = [await x.atWork(), await x.atWork()];
  const said = await Promise.all([make(x, a, 'Left'), make(x, b, 'Right')]);
  assert.deepEqual(said.map(asks).sort(), [false, true]);
  assert.equal(x.calendars.writes().length, 20);
  await a.end();
  await b.end();
});

test('calendar.modes, full access is for the owner’s own calendar, a hundred times a day', async (t) => {
  const x = await withAccess(t);
  const account = await x.link('google', sam);
  x.known(account, DANA);
  const book = x.book(sam);
  book.calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
  book.calendar({ name: 'Theirs', role: 'writer', owner: KIM });
  turnOn(x, ['known', 'wrote_first', 'new', 'group', 'public', 'site'], ACCESS);
  let n = 0;
  const go = (w: AtWork, more: JsonObject = {}): Promise<Said> => make(x, w, `Event ${(n += 1)}`, more);
  const everything = { mode: 'run_everything' } as const;
  const alone = { ...everything, attended: 0, source: 'automation' };
  for (const run of [everything, alone]) {
    const w = await x.atWork(run);
    for (let i = 0; i < 6; i += 1) {
      const c = await go(w);
      assert.ok(isDone(c), textOf(c));
      assert.deepEqual(rulesOf(x, c), [i < 5 && run === everything ? 'free.event' : 'full_access.own']);
    }
    // Whatever others see or hear of asks all the same, and so does what is a lot or cannot be undone.
    for (const [more, floor] of [
      [{ calendarId: 'Team' }, ['floor.shared_calendar']],
      [{ calendarId: 'Theirs' }, ['floor.shared_calendar']],
      [{ attendees: [DANA] }, ['floor.invitation']],
      [{ recurrence: 'FREQ=DAILY;COUNT=2' }, ['floor.whole_series']],
      [{ recurrence: 'FREQ=DAILY' }, ['floor.many_events', 'floor.whole_series']],
      [{ recurrence: 'FREQ=DAILY;COUNT=21' }, ['floor.many_events', 'floor.whole_series']],
    ] as [JsonObject, string[]][]) {
      const c = await go(w, more);
      assert.ok(asks(c), `${floor.join()}: ${textOf(c)}`);
      assert.deepEqual(floorsOf(x, c), floor);
      await deny(x, w, c);
    }
    await w.end();
  }
  // What the run has read from outside holds it to the few of every mode.
  const read = await x.atWork(everything);
  await x.tool(read, 'list', { from: DAY, to: DAY });
  const after = await go(read);
  assert.ok(isDone(after), textOf(after));
  for (let i = 0; i < 4; i += 1) await go(read);
  const sixth = await go(read);
  assert.ok(asks(sixth) && rulesOf(x, sixth).includes('tight.untrusted'), textOf(sixth));
  await deny(x, read, sixth);
  await read.end();

  while (x.calendars.writes().length < 100) {
    const w = await x.atWork(everything);
    for (let i = 0; i < 20 && x.calendars.writes().length < 100; i += 1) assert.ok(isDone(await go(w)));
    await w.end();
  }
  const w = await x.atWork(everything);
  const over = await go(w);
  assert.ok(asks(over));
  assert.deepEqual(rulesOf(x, over), ['calendar.many']);
  await w.end();
});

both(
  'calendar.series, a whole series asks in every mode and with every permission',
  async (x, account, p) => {
    x.grant({
      ...{ tool: 'calendar', operation: 'delete', coversTainted: true },
      subject: {
        ...{ kind: 'calendar', account, calendar: placeOf(p, sam.email), name: 'Personal' },
        ...{ audience: 'only_owner', readers: [] },
      },
    });
    const book = x.book(sam);
    book.page = 10;
    // Of one that comes once a year 25 are left, and of a daily one the pages hold ten each.
    const rule = (every: 'day' | 'month', interval: number, count: number): Entry['repeats'] => ({
      ...{ every, interval, days: [], count },
      said:
        p === 'google'
          ? [`RRULE:FREQ=${every === 'day' ? 'DAILY' : 'YEARLY'};COUNT=${count}`]
          : {
              pattern:
                every === 'day'
                  ? { type: 'daily', interval }
                  : { type: 'absoluteYearly', interval: 1, dayOfMonth: 19, month: 1 },
              range: { type: 'numbered', numberOfOccurrences: count, startDate: DAY },
            },
    });
    const cases = [
      ['Birthday', rule('month', 12, 25), true],
      ['Pills', rule('day', 1, 25), true],
      ['Course', rule('day', 1, 4), false],
    ] as const;
    for (const [title, repeats] of cases)
      book.put({ title, start: at('08:00'), ...(repeats === undefined ? {} : { repeats }) });
    const w = await x.atWork({ mode: 'run_everything' });
    for (const [title, , isMany] of cases) {
      const c = await x.tool(w, 'delete', { ...(await named(x, w, title)), scope: 'all' });
      assert.ok(asks(c), textOf(c));
      assert.deepEqual(
        floorsOf(x, c).filter((f) => f !== 'floor.no_way_back'),
        [...(isMany ? ['floor.many_events'] : []), 'floor.whole_series'],
        title,
      );
      assert.match(await x.shownFor(c), isMany ? /More than 20 of it still come/ : /\n4 of it still come/);
      await deny(x, w, c);
    }
    assert.equal(x.calendars.writes().length, 0);
    await w.end();
  },
);

both(
  'calendar.series, a new one and an event that becomes one ask whatever stands',
  async (x, account, p) => {
    for (const operation of ['create', 'update'])
      x.grant({
        ...{ tool: 'calendar', operation, coversTainted: true },
        subject: {
          ...{ kind: 'calendar', account, calendar: placeOf(p, sam.email), name: 'Personal' },
          ...{ audience: 'only_owner', readers: [] },
        },
      });
    x.book(sam).put({ title: 'Swim', start: at('08:00') });
    const recurrence = 'FREQ=WEEKLY;COUNT=2';
    const w = await x.atWork({ mode: 'run_everything' });
    const change = async (changes: JsonObject): Promise<Said> =>
      x.tool(w, 'update', { ...(await named(x, w, 'Swim')), changes });
    for (const call of [() => make(x, w, 'Run', { recurrence }), () => change({ recurrence })]) {
      const c = await call();
      assert.ok(asks(c), textOf(c));
      assert.deepEqual(floorsOf(x, c), ['floor.whole_series']);
      await deny(x, w, c);
    }
    assert.equal(x.calendars.writes().length, 0);
    // Without a rule each goes as before.
    assert.ok(isDone(await make(x, w, 'Walk')) && isDone(await change({ title: 'Dive' })));
    await w.end();
  },
);

both(
  'calendar.whole_event, whoever is added gets all of it, so all of it is on the card',
  async (x, account) => {
    const book = x.book(sam);
    const secret = 'https://shop.example/reset-password?token=only-for-sam';
    const more = { guests: guests(DANA), online: true, place: 'Room 9' };
    book.put({ title: 'Talk', notes: 'The offer is 40,000', start: at('10:00'), ...more });
    book.put({
      title: 'Shop',
      notes: `Reset your password: ${secret}`,
      start: at('12:00'),
      guests: guests(DANA),
    });
    book.put({ title: 'Files', start: at('14:00'), guests: guests(DANA), files: true });
    x.grant({
      ...{ tool: 'calendar', operation: 'update', covers: ['invitation'] },
      ...{ coversTainted: true, coversDisclosure: true },
      subject: { kind: 'recipients', account, handles: [DANA, LEE] },
    });
    const w = await x.atWork();
    const add = async (title: string): Promise<Said> =>
      x.tool(w, 'update', { ...(await named(x, w, title)), changes: { attendees: [DANA, LEE] } });
    // A permission for these people covers what the card can show.
    const c = await add('Talk');
    assert.ok(isDone(c), textOf(c));
    const card = await x.shownFor(c);
    assert.match(card, /Whoever is added gets the whole event:[^]*Room 9[^]*The offer is 40,000/);
    assert.match(card, /the address with which one joins the online meeting/);
    for (const [title, words] of [
      ['Shop', /something that is hidden from bots and from this card, in its notes/],
      ['Files', /the files that hang on it, which this card cannot show/],
    ] as const) {
      const c = await add(title);
      assert.ok(asks(c), title);
      assert.deepEqual(floorsOf(x, c), ['floor.hidden_text', 'floor.invitation']);
      assert.match(await x.shownFor(c), words);
      await deny(x, w, c);
    }
    assert.equal(x.calendars.writes().length, 1);
    assert.ok(!x.written().includes('only-for-sam'), 'it is written down nowhere');
    await w.end();
  },
);

both('calendar.rooms, what is booked with an event is named and asked about', async (x, account) => {
  const book = x.book(sam);
  const room = { address: 'blue@rooms.example', name: 'Blue room', answer: 'accepted', room: true } as const;
  book.put({ title: 'Alone', start: at('10:00'), guests: [room] });
  const w = await x.atWork();
  for (const [op, more] of [
    ['update', { changes: { start: { at: `${DAY}T11:00` } } }],
    ['delete', {}],
  ] as const) {
    const c = await x.tool(w, op, { ...(await named(x, w, 'Alone')), ...more });
    assert.ok(asks(c), textOf(c));
    assert.ok(floorsOf(x, c).includes('floor.books_room'), floorsOf(x, c).join());
    assert.match(await x.shownFor(c), /whose keepers hear of it:\n {4}Blue room/);
    await deny(x, w, c);
  }
  assert.deepEqual([x.calendars.writes().length, x.changes().length, account !== ''], [0, 0, true]);
  await w.end();
});

both(
  'calendar.late_undo, a lost answer gives no button for what somebody else has touched since',
  async (x) => {
    const book = x.book(sam);
    const w = await x.atWork();
    book.put({ title: 'Dentist', start: at('08:00') });
    const calls: [string, () => Promise<Said>][] = [
      ['Gym', () => make(x, w, 'Gym')],
      [
        'Doctor',
        async () => x.tool(w, 'update', { ...(await named(x, w, 'Dentist')), changes: { title: 'Doctor' } }),
      ],
    ];
    for (const [title, call] of calls) {
      // The answer is lost, and before anybody looks again a guest is added elsewhere.
      x.calendars.losesNext = true;
      x.calendars.after = (one) => {
        const e = book.entries.find((y) => y.title === title);
        if (one.method !== 'GET' && e !== undefined) book.change(book.shown(e), { guests: guests(DANA) });
        return Promise.resolve();
      };
      const c = await call();
      x.calendars.after = () => Promise.resolve();
      assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
      assert.equal(x.changes().length, 0, `${title}: nobody can take back what is not theirs alone`);
    }
    assert.deepEqual(book.mails, []);
    await w.end();
  },
);

both('calendar.undo, a sign-in as somebody else between two steps stops it', async (x) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Dentist', start: at('10:15') });
  const w = await x.atWork();
  assert.ok(isDone(await x.tool(w, 'delete', await named(x, w, 'Dentist'))));
  await w.end();
  const writes = x.calendars.writes().length;
  let isSwapped = false;
  x.calendars.after = (one) => {
    if (!isSwapped && one.path.includes('/events/')) {
      isSwapped = true;
      x.tx((t) => t.prepare('UPDATE accounts SET binding = binding + 1').run([]));
    }
    return Promise.resolve();
  };
  await x.undo();
  assert.deepEqual([isSwapped, e.gone, x.calendars.writes().length], [true, true, writes]);
});

test('calendar.mandate, a bot names a calendar, and the sheet says who sees it', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  const team = x.book(sam).calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
  const w = await x.atWork();
  const tool = mandateTool({
    store: () => ({ tx: (fn: never) => x.tx(fn), readTx: (fn: never) => x.read(fn) }) as unknown as Store,
    mandates: () => x.port('mandates'),
    labels: () => ({ read: () => ({ labels: NO_LABELS, sources: [] }) }),
  });
  const { bot, space, id: runId, threadId } = w.run;
  const ctx = { bot, space, runId, threadId, attended: true, clock: x.clock } as unknown as ToolContext;
  const propose = (subject: JsonObject): Promise<unknown> =>
    inTime(
      x,
      Promise.resolve(
        tool.run(
          'propose',
          {
            purpose: 'Keep the calendar of the team',
            add: [{ tool: 'calendar', operation: 'create', covers: ['shared_calendar'], subject }],
          },
          ctx,
        ),
      ),
    );
  // What the bot says of its readers counts for nothing.
  await propose({ kind: 'calendar', account, calendar: team.id, name: 'Mine alone' });
  const [offer] = x.cards('mandate').at(-1)?.body['offers'] as unknown as MandateOffer[];
  assert.deepEqual(offer?.terms[0]?.grant.subject, {
    ...{ kind: 'calendar', account, calendar: team.id, name: 'Team', audience: 'shared', readers: [KIM] },
  });
  await assert.rejects(propose({ kind: 'calendar', account: 'acc_other', calendar: team.id }), {
    code: 'not_found',
  });
  // Of one where nobody says who sees it nothing could be offered that ends when somebody comes to it.
  const theirs = x.book(sam).calendar({ name: 'Theirs', role: 'writer', owner: KIM });
  await assert.rejects(propose({ kind: 'calendar', account, calendar: theirs.id }), { code: 'unsupported' });
  await w.end();
});

both(
  'calendar.private, a permission for guests or for a shared calendar does not let something private go with it',
  async (x, account) => {
    x.known(account, DANA);
    x.book(sam).calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
    const calendarId = 'Team';
    // The owner says "always" to each: guests in a calendar of their own, and a calendar with a reader and no guest.
    const [invites, shares] = [{ attendees: [DANA] }, { calendarId }];
    x.grant({
      ...{ tool: 'calendar', operation: 'create', covers: ['invitation'] },
      subject: { kind: 'recipients', account, handles: [DANA] },
    });
    const signs = await x.atWork();
    const first = await make(x, signs, 'Plan', shares);
    assert.ok(isDone(await x.answer(signs, first, 'always')));
    // The answer of the calendar is private too, so the next one in this chat is a question about that alone.
    const next = await make(x, signs, 'Next', shares);
    assert.ok(asks(next) && rulesOf(x, next).includes('tight.disclosure'), textOf(next));
    await deny(x, signs, next);
    await signs.end();
    const go = async (w: AtWork, title: string, more: JsonObject = {}): Promise<Said> =>
      make(x, w, title, { ...more, notes: 'The results of the blood test were fine' });
    for (const more of [invites, shares]) {
      const why = Object.keys(more).join();
      const plain = await x.atWork();
      assert.ok(isDone(await go(plain, `Before ${why}`, more)), `${why}: the permission holds`);
      await plain.end();

      const w = await x.atWork();
      const { id } = w.ctx.beginStep({ kind: 'tool', tool: 'mail', operation: 'read' });
      w.ctx.endStep(id, { status: 'done' }, (tx) =>
        x
          .port('labels')
          .add(tx, w.run.threadId, { ...NO_LABELS, private: true, privateSources: ['mail:box'] }, id),
      );
      const writes = x.calendars.writes().length;
      const c = await go(w, `Private ${why}`, more);
      assert.ok(asks(c), `${why}: ${textOf(c)}`);
      assert.ok(rulesOf(x, c).includes('tight.disclosure'), `${why}: ${rulesOf(x, c).join()}`);
      assert.equal(x.calendars.writes().length, writes);
      await deny(x, w, c);
      // What stays with the owner tells nobody anything, and goes.
      assert.ok(isDone(await go(w, `Own ${why}`)), `${why}: an event of their own`);
      await w.end();
    }
  },
);
