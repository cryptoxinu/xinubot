import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { cardOf, done } from '../support/calendar-became.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import {
  ACTS,
  DAY,
  OWN_ACTS,
  gym,
  pass,
  soon,
  stopEverywhere,
  stopsAt,
  stopsAtDav,
  tooLate,
} from '../support/calendar-stops.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Entry } from '../support/fake-calendar/index.ts';

// What is known of a change whose answer was lost, came late or could not be read (R-633): it is done, it is not there, or
// nobody knows yet. Nothing is made twice of it, and nothing is taken back that may be the work of somebody else.

const PROVIDERS = ['google', 'microsoft'] as const;
type Provider = (typeof PROVIDERS)[number];
const DANA = 'dana@firm.example';
const both = (name: string, fn: (x: CalendarTest, account: string, p: Provider) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await calendarStart(t);
      await fn(x, await x.link(p, sam), p);
    });
};
type Work = Awaited<ReturnType<CalendarTest['atWork']>>;
async function named(x: CalendarTest, w: Work, title: string, day = DAY): Promise<JsonObject> {
  const all = eventsOf(factsOf(await x.tool(w, 'list', { from: day, to: day })));
  const e = all.find((one) => one['title'] === title) ?? assert.fail(`there is no ${title}`);
  return { account: e['account'] as string, eventId: e['id'] as string, version: e['version'] as string };
}
const live = (x: CalendarTest, title = 'Gym'): Entry[] =>
  x.book(sam).entries.filter((e) => e.title === title && !e.gone);
/** The cards about something of which nobody knows whether it was done, that the owner still has before them. */
const open = (x: CalendarTest): number =>
  x.cards('notice').filter((c) => c.body['code'] === 'outcome_unknown' && c.state === 'open').length;
const at = (time: string) => ({ at: `${DAY}T${time}`, zone: 'Europe/Vienna' });
/** What another program puts into a file. */
const withNote = (body: string): string =>
  body.replace('END:VEVENT', 'DESCRIPTION:Bring the notes\r\nEND:VEVENT');

for (const [name, act] of Object.entries(ACTS))
  for (const p of PROVIDERS)
    test(`calendar.lost_answer, stopped while ${name} is looked up: ${p}`, async (t) =>
      stopEverywhere(await stopsAt(t, p), act, { lost: true }));
for (const [name, act] of OWN_ACTS)
  test(`calendar.lost_answer, stopped while ${name} is looked up: dav`, async (t) =>
    stopEverywhere(await stopsAtDav(t, act), act, { lost: true }));

both('calendar.unclear_answer, what cannot be read is done all the same, and has no Undo', async (x) => {
  const book = x.book(sam);
  const w = await x.atWork();
  book.put({ title: 'Dentist', start: at('08:00') });
  for (const [title, call] of [
    ['Gym', () => x.tool(w, 'create', gym)],
    [
      'Doctor',
      async () => x.tool(w, 'update', { ...(await named(x, w, 'Dentist')), changes: { title: 'Doctor' } }),
    ],
  ] as const) {
    // Before anybody looks again a guest and a file are added elsewhere.
    x.calendars.garblesNext = true;
    x.calendars.after = (one) => {
      const e = book.entries.find((y) => y.title === title);
      if (one.method !== 'GET' && e !== undefined)
        book.change(book.shown(e), { guests: [{ address: DANA, answer: 'accepted' }], files: true });
      return Promise.resolve();
    };
    const c = await call();
    x.calendars.after = () => Promise.resolve();
    assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    assert.doesNotMatch(textOf(c), /Nothing was changed/);
    assert.match(factsOf(c)['undo'] as string, /no button for it this time/);
    assert.equal(live(x, title).length, 1);
  }
  assert.deepEqual([x.changes().length, book.mails.length], [0, 0]);
  await w.end();
});

both(
  'calendar.unclear_answer, one that the look after it cannot read either is not said to be undone',
  async (x) => {
    const book = x.book(sam);
    const before = await x.atWork();
    book.put({ title: 'Dentist', start: at('08:00') });
    const target = await named(x, before, 'Dentist');
    await before.end();
    const earlier: string[] = [];
    for (const [title, op, args] of [
      ['Gym', 'create', gym],
      ['Doctor', 'update', { ...target, changes: { title: 'Doctor' } }],
    ] as const) {
      // A run ends when nobody knows what became of its work, so each has its own.
      const w = await x.atWork();
      let isWritten = false;
      x.calendars.garblesNext = true;
      // From the change on the service leaves out when this event ends.
      x.calendars.spoils = (one, body) => {
        isWritten ||= one.method !== 'GET';
        const cut = (e: JsonObject): JsonObject =>
          [e['summary'], e['subject']].includes(title) ? { ...e, end: null } : e;
        const of = (field: string): JsonObject =>
          Array.isArray(body[field]) ? { [field]: (body[field] as JsonObject[]).map(cut) } : {};
        return isWritten ? { ...cut(body), ...of('items'), ...of('value') } : body;
      };
      const c = await soon(x, x.begin(w, op, args));
      x.calendars.spoils = null;
      assert.equal(x.actionOf(c).state, 'unconfirmed', textOf(c));
      assert.match(textOf(c), /nobody knows whether it was done/);
      assert.doesNotMatch(textOf(c), /Nothing was changed/);
      assert.deepEqual([live(x, title).length, open(x)], [1, 1]);
      // The one before could be read once its run was over: it is known now, and its card is closed.
      assert.ok(earlier.every((id) => x.action(id).state === 'confirmed'));
      earlier.push(x.actionOf(c).id);
      await w.end();
      await pass(x, 70_000);
    }
  },
);

both('calendar.late_change, one that comes after the look is known then, and is made once', async (x) => {
  const w = await x.atWork();
  x.calendars.holdsNext = true;
  const c = await soon(x, x.begin(w, 'create', gym));
  const { id } = x.actionOf(c);
  // Nothing of it is there, and that says nothing yet.
  assert.deepEqual([x.action(id).state, live(x).length, open(x)], ['unconfirmed', 0, 1], textOf(c));
  assert.match(textOf(c), /nobody knows whether it was done/);
  await pass(x, 2 * 60_000);
  assert.equal(x.action(id).state, 'unconfirmed');
  x.calendars.release();
  await tooLate(x);
  const { state, receipt } = x.action(id);
  assert.deepEqual([state, live(x).length, open(x)], ['confirmed', 1, 0]);
  assert.match(receipt?.ref['event'] as string, /./);
  assert.equal(x.changes().length, 0, 'nobody knows what became of it since');
  await w.end();
});

both('calendar.late_change, the same once more is the same try, and never a second event', async (x) => {
  const first = await x.atWork();
  x.calendars.holdsNext = true;
  const c = await soon(x, x.begin(first, 'create', gym));
  await first.end();
  const later = await x.atWork();
  const again = await x.tool(later, 'create', gym);
  assert.equal(factsOf(again)['done'], 'create', textOf(again));
  assert.equal(live(x).length, 1);
  // The service gets to the first one after all, and knows its number.
  x.calendars.release();
  assert.equal(live(x).length, 1);
  await tooLate(x);
  assert.deepEqual([x.actionOf(c).state, x.actionOf(again).state], ['confirmed', 'confirmed']);
  // It is there by now, so one more is made only when the owner wants one more.
  assert.match(textOf(await x.tool(later, 'create', gym)), /is in the calendar, so nothing was made/);
  assert.equal(live(x).length, 1);
  assert.equal(factsOf(await x.tool(later, 'create', { ...gym, another: true }))['done'], 'create');
  assert.equal(live(x).length, 2);
  await later.end();
});

both('calendar.late_change, what has not come for ten minutes is still not known', async (x) => {
  x.book(sam).put({ title: 'Dentist', start: at('08:00') });
  const before = await x.atWork();
  const target = await named(x, before, 'Dentist');
  await before.end();
  let n = 0;
  for (const [op, args] of [
    ['create', gym],
    ['update', { ...target, changes: { title: 'Doctor' } }],
    ['delete', target],
  ] as const) {
    // A run ends when nobody knows what became of its work, so each has its own.
    const w = await x.atWork();
    x.calendars.holdsNext = true;
    const c = await soon(x, x.begin(w, op, args));
    const { id } = x.actionOf(c);
    n += 1;
    assert.deepEqual([x.action(id).state, open(x)], ['unconfirmed', n], `${op}: ${textOf(c)}`);
    // A stop in between forgets nothing of it.
    if (op === 'create') await x.restart();
    else await w.end();
    await tooLate(x);
    assert.deepEqual([x.action(id).state, open(x)], ['unconfirmed', n], op);
  }
  assert.deepEqual([live(x).length, live(x, 'Dentist').length], [0, 1]);
});

both('calendar.taken, a later update needs the requested change and a new version', async (x) => {
  const book = x.book(sam);
  const e = book.put({ title: 'Dentist', start: at('08:00') });
  const w = await x.atWork();
  const target = await named(x, w, 'Dentist');
  x.calendars.acceptsNext = 'later';
  const c = await soon(x, x.begin(w, 'update', { ...target, changes: { title: 'Doctor' } }));
  const { id } = x.actionOf(c);
  assert.deepEqual([x.action(id).state, e.title, open(x)], ['unconfirmed', 'Dentist', 1], textOf(c));
  assert.equal(x.changes().length, 0);
  await w.end();
  x.calendars.release();
  await tooLate(x);
  assert.deepEqual([x.action(id).state, e.title, open(x)], ['confirmed', 'Doctor', 0]);
  assert.equal(x.calendars.writes().length, 1);
});

both('calendar.taken, a deletion that is only taken is not done while the event is there', async (x) => {
  x.book(sam).put({ title: 'Dentist', start: at('08:00') });
  const before = await x.atWork();
  const target = await named(x, before, 'Dentist');
  await before.end();
  const w = await x.atWork();
  x.calendars.acceptsNext = 'later';
  const c = await soon(x, x.begin(w, 'delete', target));
  const { id } = x.actionOf(c);
  assert.deepEqual(
    [x.action(id).state, live(x, 'Dentist').length, open(x), x.changes().length],
    ['unconfirmed', 1, 1, 0],
    textOf(c),
  );
  assert.match(textOf(c), /nobody knows/);
  await w.end();
  // The service gets to it, and nothing was asked of it a second time.
  x.calendars.release();
  await tooLate(x);
  const { state, receiptLevel } = x.action(id);
  assert.deepEqual([state, receiptLevel, open(x)], ['confirmed', 'read_back', 0]);
  assert.deepEqual([live(x, 'Dentist').length, x.calendars.writes().length], [0, 1]);
});

both('calendar.lost_answer, an answer that is looked up says for which time it was', async (x, account) => {
  const guests = [{ address: sam.email, answer: 'none' as const }];
  const e = x.book(sam).put({ title: 'Lunch', start: at('12:00'), by: DANA, guests });
  const w = await x.atWork();
  const { eventId = '' } = await named(x, w, 'Lunch');
  const c = await x.tool(w, 'respond', { account, eventId, response: 'accepted' });
  x.calendars.losesNext = true;
  const said = await x.answer(w, c);
  assert.equal(e.guests[0]?.answer, 'accepted', textOf(said));
  const { state, receipt } = x.actionOf(c);
  assert.equal(state, 'confirmed');
  assert.equal((receipt?.ref['start'] as { at?: string } | undefined)?.at, `${DAY}T12:00`);
  await w.end();
});

for (const result of ['create', 'delete', 'gone', 'gone after acknowledgement'] as const)
  for (const legacy of [false, true])
    test(`calendar.write_once, Undo before receipt: ${result}, ${legacy ? 'legacy' : 'new'}`, async (t) => {
      const { x, of } = await stopsAt(t, 'google');
      const op = result === 'delete' ? 'delete' : 'create';
      // At this restart the run ends before the engine looks up the action.
      const w = await x.atWork({ recoveries: 3 });
      if (op === 'delete') x.book(sam).put({ title: 'Gym', start: at('18:00') });
      const args = op === 'delete' ? await named(x, w, 'Gym') : gym;
      const stopped = Promise.withResolvers<void>();
      of.meet((step) => {
        if (step !== 'before_receipt_commit') return Promise.resolve();
        stopped.resolve();
        return new Promise(() => undefined);
      });
      try {
        const call = x.begin(w, op, args).then((c) => assert.fail(textOf(c)));
        await soon(x, Promise.race([stopped.promise, call]));
      } finally {
        of.meet(null);
      }
      const card = x.changes()[0] ?? assert.fail('Undo was not offered before the receipt');
      const action = x.read((r) =>
        r.prepare("SELECT id FROM actions WHERE run_id = ? AND state = 'dispatched'").get([w.run.id]),
      );
      const id = action?.['id'];
      assert.ok(typeof id === 'string');
      const markDeleted = (): void => {
        const made = live(x)[0] ?? assert.fail('the creation did not reach Google');
        made.gone = true;
      };
      if (result === 'gone') markDeleted();
      // At first the service says nothing about this number, not even that the event was deleted.
      if (result === 'gone after acknowledgement')
        x.calendars.refuse({ status: 404, body: '{}' }, { times: 100, when: /\/events\// });
      if (legacy) {
        await x.restart((db) => {
          const cleared = db.prepare('UPDATE cards SET action_id = NULL WHERE id = ?').run(card.id);
          assert.equal(cleared.changes, 1);
        });
      } else {
        const saved = x.read((r) => r.prepare('SELECT action_id FROM cards WHERE id = ?').get([card.id]));
        assert.equal(saved?.['action_id'], id);
        await x.restart();
      }
      if (result === 'gone after acknowledgement') {
        await pass(x, 45_000);
        assert.equal(x.action(id).state, 'unconfirmed');
        const old = cardOf(x, id);
        assert.equal(old.state, 'open');
        x.tx((tx) => tx.updateCard(old.id, { state: 'resolved', resolvedBy: x.phone.deviceId }));
        markDeleted();
        x.calendars.refusals.length = 0;
        await soon(x, x.port('engine').lookAgain(id));
        assert.deepEqual(cardOf(x, id), { ...old, state: 'resolved' });
      } else await pass(x, 20_000);
      assert.equal(x.run(w.run.id).state, 'outcome_unknown');
      assert.equal(x.action(id).state, 'confirmed');
      assert.equal(x.calendars.writes().length, 1);
      const told = x.cards('notice').filter((c) => {
        const code = c.body['code'];
        return code === 'calendar_changed' || code === 'outcome_done' || code === 'outcome_not_done';
      });
      if (result === 'gone' || result === 'gone after acknowledgement') {
        assert.equal(x.action(id).receipt?.ref['gone'], true);
        assert.equal(open(x), 0);
        assert.deepEqual(
          told.map((c) => [c.id, c.state, c.body['code']]),
          [[card.id, 'open', 'outcome_done']],
        );
        const body = told[0]?.body ?? assert.fail();
        assert.match(body['text'] as string, /deleted since/);
        assert.deepEqual(body['actions'], ['open', 'ack']);
        const saved = x.read((r) => r.prepare('SELECT action_id FROM cards WHERE id = ?').get([card.id]));
        assert.equal(saved?.['action_id'], id);
        const undo = x.read((r) =>
          r.prepare('SELECT 1 FROM cursors WHERE stream = ?').get([`card:${card.id}`]),
        );
        assert.equal(undo, undefined);
        return;
      }
      assert.deepEqual(told, [card]);
      assert.equal(card.state, 'open');
      assert.deepEqual(card.body['actions'], ['undo', 'ack']);
      await x.undo(card.id);
      assert.equal(live(x).length, op === 'delete' ? 1 : 0);
    });

both(
  'calendar.lost_answer, a deletion that the next daemon looks up has its Undo where the service proves it',
  async (x, _, p) => {
    const e = x.book(sam).put({ title: 'Dentist', start: at('08:00') });
    const w = await x.atWork();
    const target = await named(x, w, 'Dentist');
    const over = Promise.withResolvers<undefined>();
    x.calendars.after = (one) => {
      if (one.method === 'GET') return Promise.resolve();
      over.resolve(undefined);
      return new Promise(() => undefined);
    };
    void x.begin(w, 'delete', target).catch(() => undefined);
    await over.promise;
    x.calendars.after = () => Promise.resolve();
    await x.restart();
    await pass(x, 20_000);
    assert.equal(e.gone, true);
    // Microsoft says no more than that it is not there, which it says of one that was moved as well.
    assert.equal(x.changes().length, p === 'google' ? 1 : 0);
    if (p === 'microsoft') return;
    await x.undo();
    assert.equal(live(x, 'Dentist').length, 1);
  },
);

both('calendar.lost_answer, an event that was put into another calendar meanwhile is found', async (x) => {
  const book = x.book(sam);
  const team = book.calendar({ name: 'Team' });
  const w = await x.atWork();
  const moves = (title: string): void => {
    x.calendars.losesNext = true;
    x.calendars.after = (one) => {
      const e = book.entries.find((y) => y.title === title);
      if (one.method !== 'GET' && e !== undefined) e.calendar = team.id;
      return Promise.resolve();
    };
  };
  moves('Gym');
  const c = await soon(x, x.begin(w, 'create', gym));
  assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
  // Into one that nobody can read now: then nobody knows, however long it takes.
  moves('Swim');
  x.calendars.refuse({ status: 403, body: '{}' }, { times: 200, when: /cal1/ });
  const lost = await soon(x, x.begin(w, 'create', { ...gym, title: 'Swim' }));
  const { id } = x.actionOf(lost);
  await tooLate(x);
  assert.deepEqual([x.action(id).state, open(x)], ['unconfirmed', 1]);
  await w.end();
});

for (const op of ['create', 'delete'] as const)
  test(`calendar.lost_answer, a new binding during credential renewal cannot confirm a ${op}`, async (t) => {
    const x = await calendarStart(t);
    await x.link('google', sam);
    const w = await x.atWork();
    x.book(sam).put({ title: 'Dentist', start: at('08:00') });
    const args = op === 'create' ? gym : await named(x, w, 'Dentist');
    const { calendars } = x;
    calendars.losesNext = true;
    let reads = 0;
    let refused = false;
    calendars.after = (one) => {
      if (one.method !== 'GET') {
        calendars.refuse({ status: 401, body: '{}' }, { when: /\/events\// });
      } else if (one.status === 401) {
        refused = true;
        x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run([]));
      } else if (refused && one.path.includes('/events/')) {
        reads += 1;
      }
      return Promise.resolve();
    };
    const c = await done(x, w, op, args);
    await tooLate(x);
    assert.ok(refused);
    assert.deepEqual([reads, x.actionOf(c).state, x.changes().length], [0, 'unconfirmed', 0]);
    await w.end();
  });

// -- At a server of CalDAV

test('calendar.late_change, a file that comes late is known then, and the same is never put twice: dav', async (t) => {
  const { x, dav, home, connect } = await davStart(t);
  await connect();
  const first = await x.atWork();
  dav.holdsNext = true;
  const c = await soon(x, x.begin(first, 'create', gym));
  assert.deepEqual([x.actionOf(c).state, home.files.size], ['unconfirmed', 0], textOf(c));
  await first.end();
  const w = await x.atWork();
  const again = await x.tool(w, 'create', gym);
  assert.equal(factsOf(again)['done'], 'create', textOf(again));
  dav.release();
  assert.equal(home.files.size, 1);
  await tooLate(x);
  assert.deepEqual([x.actionOf(c).state, home.files.size], ['confirmed', 1]);
  await w.end();
});

test('calendar.lost_answer, a renamed file in the same calendar is still there: dav', async (t) => {
  const { x, dav, home, connect } = await davStart(t);
  await connect();
  dav.put(home, 'old.ics', [`${VIENNA}${DAY.replaceAll('-', '')}T120000`, 'DURATION:PT1H', 'SUMMARY:Gym']);
  const w = await x.atWork();
  const target = await named(x, w, 'Gym');
  dav.holdsNext = true;
  dav.before = (one) => {
    if (one.method === 'DELETE') {
      const file = home.files.get('old.ics') ?? assert.fail('missing original file');
      home.files.delete('old.ics');
      dav.keep(home, 'renamed.ics', file.body);
    }
    return Promise.resolve();
  };
  const c = await done(x, w, 'delete', target);
  await tooLate(x);
  assert.ok(home.files.has('renamed.ics'));
  assert.deepEqual([x.actionOf(c).state, x.changes().length], ['unconfirmed', 0]);
  await w.end();
});

for (const knowsNumbers of [true, false])
  test(`calendar.lost_answer, a file in another collection is found by its number: dav, ${knowsNumbers ? 'by a search' : 'without one'}`, async (t) => {
    const { x, dav, home, connect } = await davStart(t);
    await connect();
    const other = dav.calendar('Club', { sharedWith: [] });
    dav.knowsNumbers = knowsNumbers;
    dav.losesNext = true;
    dav.after = (one) => {
      if (one.method === 'PUT') {
        const [file] = [...home.files.values()];
        home.files.clear();
        if (file !== undefined) dav.keep(other, 'moved.ics', file.body);
      }
      return Promise.resolve();
    };
    const w = await x.atWork();
    const c = await soon(x, x.begin(w, 'create', gym));
    dav.after = () => Promise.resolve();
    await tooLate(x);
    // Where nobody can look for it, nobody says that it was not made.
    assert.equal(x.actionOf(c).state, knowsNumbers ? 'confirmed' : 'unconfirmed', textOf(c));
    assert.deepEqual([home.files.size, other.files.size, x.changes().length], [0, 1, 0]);
    await w.end();
  });

for (const saysMark of [true, false])
  test(`calendar.unclear_answer, an entry that somebody wrote over at once has no Undo: dav, ${saysMark ? 'with' : 'without'} a mark`, async (t) => {
    const { x, dav, home, connect } = await davStart(t);
    await connect();
    dav.saysMark = saysMark;
    const w = await x.atWork();
    const make = (title: string) => x.tool(w, 'create', { ...gym, title });
    assert.match(factsOf(await make('Swim'))['undo'] as string, /the owner has a button/);
    dav.after = (one) => {
      const file = home.files.get(one.path.slice(one.path.lastIndexOf('/') + 1));
      if (one.method === 'PUT' && file !== undefined)
        dav.keep(home, one.path.slice(one.path.lastIndexOf('/') + 1), withNote(file.body));
      return Promise.resolve();
    };
    const c = await make('Gym');
    dav.after = () => Promise.resolve();
    assert.equal(factsOf(c)['done'], 'create', textOf(c));
    assert.match(factsOf(c)['undo'] as string, /no button for it this time/);
    assert.equal(x.changes().length, 1);
    await w.end();
  });

for (const saysMark of [true, false])
  test(`calendar.undo, one of a series does not go back into a series that was changed: dav, ${saysMark ? 'with' : 'without'} a mark`, async (t) => {
    const { x, dav, home, connect } = await davStart(t);
    await connect();
    dav.saysMark = saysMark;
    dav.put(home, 'choir.ics', [
      ...[`${VIENNA}20270119T190000`, 'DURATION:PT2H', 'SUMMARY:Choir', 'RRULE:FREQ=WEEKLY;COUNT=5'],
    ]);
    const body = (): string => home.files.get('choir.ics')?.body ?? '';
    const w = await x.atWork();
    const take = async (day: string): Promise<void> => {
      const c = await x.tool(w, 'delete', { ...(await named(x, w, 'Choir', day)), scope: 'this' });
      const said = c.wait?.needs === 'approval' ? await x.answer(w, c) : c;
      assert.equal(factsOf(said)['done'], 'delete', textOf(said));
    };
    await take('2027-01-26');
    assert.match(body(), /EXDATE/);
    await x.undo();
    assert.doesNotMatch(body(), /EXDATE/, 'the series is as the deletion has left it');
    await take('2027-02-02');
    dav.keep(home, 'choir.ics', withNote(body()));
    const theirs = body();
    await x.undo();
    assert.equal(body(), theirs, 'it is another series now');
    const last = x.cards('notice').at(-1);
    assert.match(last?.body['text'] as string, /was changed since, so nothing was put back/);
    await w.end();
  });
