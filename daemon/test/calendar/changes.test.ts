import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Mode } from '@xinu/proto';
import { registerFloor } from '../../src/policy/index.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Entry } from '../support/fake-calendar/index.ts';

const PROVIDERS = ['google', 'microsoft'] as const;
const both = (name: string, fn: (x: CalendarTest, id: string) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await calendarStart(t);
      await fn(x, await x.link(p, sam));
    });
};
const DAY = '2027-01-19';
const at = (time: string, day = DAY) => ({ at: `${day}T${time}`, zone: 'Europe/Vienna' });
const DANA = 'dana@firm.example';
const guests = (...all: string[]): Entry['guests'] => all.map((address) => ({ address, answer: 'accepted' }));

/** What a change needs to name the event with this title, as a bot has just read it. */
async function named(x: CalendarTest, w: AtWork, title: string): Promise<JsonObject> {
  const all = eventsOf(factsOf(await x.tool(w, 'list', { from: DAY, to: DAY })));
  const e = all.find((one) => one['title'] === title) ?? assert.fail(`there is no ${title}`);
  return { account: e['account'] as string, eventId: e['id'] as string, version: e['version'] as string };
}
/** So many days ago that change was made. */
const age = (x: CalendarTest, card: string, days: number): void =>
  void x.tx((t) =>
    t
      .prepare('UPDATE cursors SET created_at = created_at - ? WHERE stream = ?')
      .run([days * 86_400_000, `card:${card}`]),
  );
type Said = Awaited<ReturnType<CalendarTest['tool']>>;
const asks = (c: Said): boolean => c.wait?.needs === 'approval';
/** Why it asked at step 4. */
const rulesOf = (x: CalendarTest, c: Said): string[] =>
  x.actionOf(c).decision.rules.flatMap((r) => (r.step === 4 ? [r.ruleId] : []));

both('calendar.diff, the card has every field that changes and everybody who hears of it', async (x) => {
  const book = x.book(sam);
  book.put({
    title: 'Review',
    place: 'Room 1',
    start: at('15:00'),
    guests: guests(DANA, 'lee@firm.example'),
  });
  const w = await x.atWork();
  const c = await x.tool(w, 'update', {
    ...(await named(x, w, 'Review')),
    changes: {
      start: { at: `${DAY}T16:30` },
      location: 'Room 2',
      attendees: [DANA, 'New@else.example'],
    },
  });
  assert.ok(asks(c), textOf(c));
  assert.equal(x.calendars.writes().length, 0);
  assert.equal(
    await x.shownFor(c),
    [
      `Change “Review” in “Personal” of ${x.account(x.actionOf(c).account ?? '').label}`,
      'Time, now:\n    Tue 2027-01-19 15:00–16:00 (Europe/Vienna)\nTime, then:\n    Tue 2027-01-19 16:30–17:30 (Europe/Vienna)',
      'Place, now:\n    Room 1\nPlace, then:\n    Room 2',
      'Invited, now:\n    dana@firm.example\n    lee@firm.example\nInvited, then:\n    dana@firm.example\n    new@else.example',
      `Whoever is added gets the whole event:\n${[
        'Title: Review',
        ...['Time:', '    Tue 2027-01-19 16:30–17:30 (Europe/Vienna)', 'Place:', '    Room 2'],
        ...['Invited:', '    dana@firm.example', '    new@else.example'],
      ]
        .map((l) => `    ${l}`)
        .join('\n')}`,
      'These people are told of it:\n    dana@firm.example (you have never written to them)\n    lee@firm.example (you have never written to them)\n    new@else.example (you have never written to them)',
      'Nobody else can see this calendar.',
    ].join('\n\n'),
  );
  const done = await x.answer(w, c);
  assert.equal(factsOf(done)['done'], 'update');
  assert.deepEqual(
    [book.entries[0]?.place, book.entries[0]?.guests.map((g) => g.address)],
    ['Room 2', [DANA, 'new@else.example']],
  );
  assert.deepEqual(book.mails.map((m) => m.to).sort(), [DANA, 'lee@firm.example', 'new@else.example']);
  assert.equal(x.changes().length, 0, 'what others were told of is not taken back with a button');
  await w.end();
});

both('calendar.stale_version, a change elsewhere is a conflict, before the yes and after it', async (x) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Review', start: at('15:00'), guests: guests(DANA) });
  const w = await x.atWork();
  const old = await named(x, w, 'Review');
  book.change(book.shown(e), { place: 'Elsewhere' });
  const late = await x.tool(w, 'update', { ...old, changes: { title: 'Preview' } });
  assert.match(textOf(late), /was changed since it was read/);

  for (const [n, elsewhere] of [
    { start: at('17:00'), end: at('18:00') },
    { guests: guests(DANA, 'x@else.example') },
  ].entries()) {
    const c = await x.tool(w, 'delete', await named(x, w, 'Review'));
    assert.ok(asks(c), textOf(c));
    // The second card says why the owner is asked again, and what is different.
    assert.equal(rulesOf(x, c).includes('late.changed'), n > 0);
    assert.match(
      (x.actionOf(c).facts.changed ?? []).join(' '),
      n > 0 ? /Before: .*15:00.*Now: .*17:00/ : /^$/,
    );
    book.change(book.shown(e), elsewhere);
    const said = await x.answer(w, c);
    assert.match(textOf(said), /was changed since it was read.*Nothing was changed/);
    assert.equal(x.actionOf(c).state, 'failed');
  }
  assert.deepEqual([e.gone, book.mails.length], [false, 0]);
  await w.end();
});

both(
  'calendar.delete, one of the owner’s own comes back with Undo, and a series asks each time, also when it is made',
  async (x) => {
    const book = x.book(sam);
    book.put({ title: 'Dentist', place: 'Main street', start: at('10:15') });
    const w = await x.atWork();
    const gone = await x.tool(w, 'delete', await named(x, w, 'Dentist'));
    assert.equal(factsOf(gone)['done'], 'delete', textOf(gone));
    assert.equal(book.between(sam.email, 0, 9e15, (e) => e.id).length, 0);
    await x.undo();
    const [back] = eventsOf(factsOf(await x.tool(w, 'list', { from: DAY, to: DAY })));
    assert.deepEqual([back?.['title'], back?.['location']], ['Dentist', 'Main street']);
    assert.deepEqual(book.mails, []);

    for (const [n, isMany] of [
      [20, false],
      [21, true],
    ] as const) {
      const made = await x.tool(w, 'create', {
        ...{ title: `Run ${n}`, start: { at: `${DAY}T07:00` }, recurrence: `FREQ=DAILY;COUNT=${n}` },
      });
      assert.ok(asks(made), textOf(made));
      assert.deepEqual(rulesOf(x, made).sort(), [
        ...(isMany ? ['floor.many_events'] : []),
        'floor.whole_series',
      ]);
      if (isMany) assert.match(await x.shownFor(made), /These are more than 20 events/);
      assert.equal(factsOf(await x.answer(w, made))['done'], 'create');
      const c = await x.tool(w, 'delete', { ...(await named(x, w, `Run ${n}`)), scope: 'all' });
      assert.ok(asks(c));
      assert.equal(x.actionOf(c).decision.floor, true);
      assert.deepEqual(
        rulesOf(x, c).filter((r) => r === 'floor.whole_series' || r === 'floor.many_events'),
        ['floor.whole_series', ...(isMany ? ['floor.many_events'] : [])],
      );
      assert.match(await x.shownFor(c), isMany ? /More than 20 of it still come/ : /20 of it still come/);
      await x.answer(w, c);
    }
    await w.end();
  },
);

both('calendar.undo, a change is taken back once, and never over what was written since', async (x) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Dentist', place: 'Main street', start: at('10:15'), end: at('11:00') });
  const w = await x.atWork();
  const move = async (to: string): Promise<void> => {
    const c = await x.tool(w, 'update', {
      ...{ ...(await named(x, w, 'Dentist')), changes: { start: { at: `${DAY}T${to}` } } },
    });
    assert.equal(factsOf(c)['undo'] !== undefined, true, textOf(c));
  };
  await move('15:00');
  assert.match(x.changes()[0]?.body['text'] as string, /“Dentist” was moved to Tue 2027-01-19 15:00–15:45/);
  await x.undo();
  assert.deepEqual([e.start.at, e.end.at], [`${DAY}T10:15`, `${DAY}T11:00`]);
  await assert.rejects(x.undo(), /cannot be taken back any more/);

  await move('16:00');
  book.change(book.shown(e), { place: 'Side street' });
  await x.undo();
  assert.deepEqual([e.start.at, e.place], [`${DAY}T16:00`, 'Side street']);
  const said = x.cards('notice').map((c) => c.body['text'] as string);
  assert.match(said.at(-1) ?? '', /was changed since, so nothing was put back/);

  // A new event goes away again.
  await x.tool(w, 'create', { title: 'Gym', start: { at: `${DAY}T18:00` } });
  await x.undo();
  assert.equal(book.entries.find((one) => one.title === 'Gym')?.gone, true);
  await w.end();
});

both('calendar.undo, the old version does not confirm a delayed undo', async (x) => {
  const event = x.book(sam).put({ title: 'Dentist', start: at('10:15') });
  const w = await x.atWork();
  await x.tool(w, 'update', { ...(await named(x, w, 'Dentist')), changes: { title: 'Doctor' } });
  await w.end();
  x.calendars.acceptsNext = 'later';
  await x.undo();
  assert.equal(event.title, 'Doctor');
  const text = x.cards('notice').at(-1)?.body['text'];
  assert.ok(typeof text === 'string');
  assert.match(text, /can’t confirm whether Undo worked/);
  assert.equal(x.calendars.writes().length, 2);
});

both('calendar.undo, a press goes on after the service was away and after a crash', async (x) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Dentist', start: at('10:15') });
  const w = await x.atWork();
  await x.tool(w, 'update', { ...(await named(x, w, 'Dentist')), changes: { title: 'Doctor' } });
  await w.end();
  x.calendars.refuse({ status: 503 }, { times: 4 });
  await x.undo();
  assert.equal(e.title, 'Doctor');
  // However long that takes: whoever has pressed gets it.
  age(x, x.changes().at(-1)?.id ?? '', 8);
  await x.job('calendar.undo');
  await x.restart();
  for (let n = 0; n < 200 && (e.title as string) === 'Doctor'; n += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await x.clock.advance(500);
  }
  assert.equal(e.title, 'Dentist');
});

both('calendar.undo, what an event held before is kept for a week and no longer', async (x) => {
  const book = x.book(sam);
  const [a, b] = [
    book.put({ title: 'Dentist', start: at('10:15') }),
    book.put({ title: 'Lunch', start: at('12:00') }),
  ];
  const w = await x.atWork();
  await x.tool(w, 'update', { ...(await named(x, w, 'Dentist')), changes: { title: 'Doctor' } });
  await x.tool(w, 'update', { ...(await named(x, w, 'Lunch')), changes: { title: 'Brunch' } });
  await w.end();
  const [first = '', second = ''] = x.changes().map((c) => c.id);
  age(x, first, 8);
  age(x, second, 6);
  await x.job('calendar.undo');
  await assert.rejects(x.undo(first), /cannot be taken back any more/);
  await x.undo(second);
  assert.deepEqual([a.title, b.title], ['Doctor', 'Lunch']);
});

test('calendar.unasked, only so many changes of a run go without a yes, and none while nobody is there', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  const book = x.book(sam);
  for (let n = 1; n <= 8; n += 1) book.put({ title: `Event ${n}`, start: at(`0${n}:00`) });
  const w = await x.atWork();
  for (let n = 1; n <= 5; n += 1)
    assert.equal(factsOf(await x.tool(w, 'delete', await named(x, w, `Event ${n}`)))['done'], 'delete');
  const sixth = await x.tool(w, 'delete', await named(x, w, 'Event 6'));
  assert.ok(asks(sixth), textOf(sixth));
  assert.ok(x.actionOf(sixth).decision.rules.some((r) => r.ruleId === 'calendar.many'));
  x.decide(x.actionOf(sixth).id, 'deny');
  await w.end();
  const alone = await x.atWork({ attended: 0, source: 'automation' });
  assert.ok(asks(await x.tool(alone, 'delete', await named(x, alone, 'Event 7'))));
  await alone.end();
});

both(
  'calendar.floors, whoever invites others or answers for the owner is asked in every mode',
  async (x, id) => {
    const book = x.book(sam);
    book.put({ title: 'Mine', start: at('09:00') });
    book.put({ title: 'Ours', start: at('11:00'), guests: guests(DANA) });
    book.put({ title: 'Theirs', start: at('13:00'), by: DANA, guests: guests(sam.email) });
    // The owner knows Dana, and has allowed this account as far as a permission can.
    x.known(id, DANA);
    for (const operation of ['create', 'update', 'delete', 'respond'])
      x.grant({ tool: 'calendar', operation, subject: { kind: 'account', account: id } });
    const calls: [string, (w: AtWork) => Promise<JsonObject>][] = [
      ['create', () => Promise.resolve({ title: 'New', start: { at: `${DAY}T17:00` }, attendees: [DANA] })],
      ['update', async (w) => ({ ...(await named(x, w, 'Mine')), changes: { attendees: [DANA] } })],
      ['update', async (w) => ({ ...(await named(x, w, 'Ours')), changes: { title: 'Us' } })],
      ['update', async (w) => ({ ...(await named(x, w, 'Ours')), changes: { attendees: [] } })],
      ['delete', (w) => named(x, w, 'Ours')],
      ['delete', (w) => named(x, w, 'Theirs')],
    ];
    const answer = async (w: AtWork): Promise<JsonObject> => {
      const { account, eventId } = await named(x, w, 'Theirs');
      return { account: account ?? '', eventId: eventId ?? '', response: 'accepted' };
    };
    for (const mode of ['ask', 'run_everything'] satisfies Mode[])
      for (const attended of [1, 0])
        for (const [op, args] of [...calls, ['respond', answer] as const]) {
          const w = await x.atWork({ mode, attended, ...(attended === 0 ? { source: 'automation' } : {}) });
          const c = await x.tool(w, op, await args(w));
          const which = `${op} ${mode} ${attended === 1 ? 'attended' : 'alone'}: ${textOf(c)}`;
          // Also in a routine: nothing is refused, and the question waits for the owner.
          assert.ok(asks(c), which);
          assert.ok(
            rulesOf(x, c).includes(op === 'respond' ? 'floor.answers_invitation' : 'floor.invitation'),
            which,
          );
          await w.end();
        }
    assert.deepEqual([x.calendars.writes().length, book.mails.length], [0, 0]);
  },
);

test('calendar.floors, a floor that throws asks, too', async (t) => {
  const broken = (): never => {
    throw new Error('it is broken');
  };
  const x = await calendarStart(t, { wire: () => registerFloor('calendar', 'create', null, broken) });
  await x.link('google', sam);
  const w = await x.atWork();
  assert.ok(asks(await x.tool(w, 'create', { title: 'Gym', start: { at: `${DAY}T18:00` } })));
  await w.end();
});

both('calendar.standing, a permission for exactly these people covers the next invitation', async (x) => {
  const w = await x.atWork();
  const invite = (title: string, ...attendees: string[]) =>
    x.tool(w, 'create', { title, start: { at: `${DAY}T17:00` }, attendees });
  const first = await invite('One', DANA);
  assert.ok(asks(first));
  assert.ok(x.actionOf(first).decision.choices.includes('always'), 'the card offers "From now on"');
  await x.answer(w, first, 'always');
  assert.equal(factsOf(await invite('Two', DANA))['done'], 'create');
  assert.ok(asks(await invite('Three', DANA, 'lee@firm.example')));
  await w.end();
});

both('calendar.respond, the owner says yes, and the one who called it is told', async (x) => {
  const book = x.book(sam);
  const e = book.put({
    title: 'Lunch',
    start: at('12:00'),
    by: DANA,
    guests: [{ address: sam.email, answer: 'none' }],
  });
  const w = await x.atWork();
  const { account = '', eventId = '' } = await named(x, w, 'Lunch');
  const c = await x.tool(w, 'respond', { account, eventId, response: 'accepted', comment: 'With pleasure' });
  assert.match(await x.shownFor(c), /^Answer “Yes” to “Lunch”[^]*With these words:\n {4}With pleasure/);
  assert.equal(factsOf(await x.answer(w, c))['done'], 'respond');
  assert.equal(e.guests[0]?.answer, 'accepted');
  assert.deepEqual(book.mails, [{ to: DANA, about: 'Lunch', what: 'answered' }]);

  // It is moved after the owner has seen the card.
  const again = await x.tool(w, 'respond', { account, eventId, response: 'tentative' });
  book.change(book.shown(e), { start: at('07:00'), end: at('08:00') });
  assert.match(textOf(await x.answer(w, again)), /was changed since it was read/);
  assert.equal(e.guests[0]?.answer, 'accepted');
  await w.end();
});

both(
  'calendar.audience, a calendar that others can see asks, also when it is shared at the last moment',
  async (x) => {
    const book = x.book(sam);
    const team = book.calendar({ name: 'Team', seenBy: [{ address: 'kim@firm.example', role: 'reader' }] });
    const w = await x.atWork();
    const make = (title: string, calendarId?: string) =>
      x.tool(w, 'create', {
        ...{ title, start: { at: `${DAY}T18:00` }, ...(calendarId === undefined ? {} : { calendarId }) },
      });
    const shared = await make('For all', team.name);
    assert.ok(asks(shared));
    assert.deepEqual(rulesOf(x, shared), ['floor.shared_calendar']);
    assert.match(await x.shownFor(shared), /Others who can see this calendar:\n {4}kim@firm.example/);
    await x.answer(w, shared, 'deny');
    assert.equal(factsOf(await make('For me'))['done'], 'create');
    // Nobody can say who sees it.
    x.calendars.refuse({ status: 403 }, { times: 2, when: /acl$|calendarPermissions$/ });
    const unknown = await make('For whom');
    assert.deepEqual(rulesOf(x, unknown), ['floor.shared_calendar']);
    assert.match(await x.shownFor(unknown), /The service does not say who can see this calendar\./);
    await x.answer(w, unknown, 'deny');
    // It is the owner's own when it is looked at, and shared before it is written.
    let looks = 0;
    x.calendars.after = (one) => {
      if (/acl$|calendarPermissions$/.test(one.path) && ++looks === 1)
        book.calendars[0]?.seenBy.push({ address: 'lee@firm.example', role: 'reader' });
      return Promise.resolve();
    };
    const before = book.entries.length;
    const late = await make('Only mine');
    assert.ok(asks(late), textOf(late));
    assert.equal(book.entries.length, before);
    await w.end();
  },
);

test('calendar.hidden, a link that lets somebody in is not shown and not lost', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  const secret = 'https://shop.example/reset-password?token=only-for-sam';
  const book = x.book(sam);
  const e = book.put({ title: 'Shop', notes: `Reset your password: ${secret}`, start: at('10:00') });
  const w = await x.atWork();
  const seen = textOf(await x.tool(w, 'list', { from: DAY, to: DAY }));
  assert.match(seen, /\[reset link hidden\]/);
  const over = await x.tool(w, 'update', {
    ...{
      ...(await named(x, w, 'Shop')),
      changes: { notes: 'Reset your password: [reset link hidden], today' },
    },
  });
  assert.match(textOf(over), /hidden from bots and would be lost/);
  assert.ok(e.notes.includes(secret));
  assert.equal(
    factsOf(await x.tool(w, 'update', { ...(await named(x, w, 'Shop')), changes: { title: 'Buy' } }))['done'],
    'update',
  );
  assert.ok(e.notes.includes(secret));
  assert.ok(!x.written().includes('only-for-sam'), 'it is written down nowhere');
  await w.end();
});
