import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { handleFrom } from '../../src/memory/people.ts';
import { type CalendarDaemon, calendarDaemon } from '../support/calendar-daemon.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { FakeMail } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { connectOn } from '../support/mail-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { Refused } from '../support/scripted-client.ts';
import { finds } from '../support/spellings.ts';
import { everywhere, items } from '../vault/catch-lab.ts';

const ZONE = 'Europe/Vienna';
const mia = { ...sam, id: 'person-9', email: 'mia@home.example' };
const zoe = { ...sam, id: 'person-8', email: 'zoe@home.example' };
/** Tomorrow on the clock of the owner. */
const DAY = Temporal.Now.zonedDateTimeISO(ZONE).toPlainDate().add({ days: 1 }).toString();
const at = (time: string) => ({ at: `${DAY}T${time}`, zone: ZONE });
const DANA = { address: 'dana@firm.example', name: 'Dana', answer: 'accepted' as const };

const use = (name: string, operation: string, args: JsonObject): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation, args } } },
    { stop: 'tool_calls' },
  ],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

async function played(t: TestContext, o: { spaces?: string[] } = {}) {
  const next: (() => Turn)[] = [];
  const x = await calendarDaemon(t, () => next.shift()?.(), { ...o, zone: ZONE });
  const heard = (): string => textOf(x.d.script.seen.at(-1));
  /** The first event of what the bot has just read, by its names. */
  const read = (): JsonObject => {
    // The text of the result is JSON in JSON, and a version can have quotes of its own.
    const [line = ''] = heard()
      .split('\n')
      .filter((l) => l.includes('"tool_result"') && l.includes('\\"events\\"'))
      .slice(-1);
    const { content } = JSON.parse(line) as { content: string };
    const { events } = JSON.parse(content.slice(0, content.lastIndexOf('}') + 1)) as { events: JsonObject[] };
    const [e = {}] = events;
    return { account: e['account'] ?? '', eventId: e['id'] ?? '', version: e['version'] ?? '' };
  };
  return { ...x, next, heard, read };
}
const waiting = (x: CalendarDaemon): JsonObject[] =>
  x.d
    .rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'")
    .map((c) => JSON.parse(String(c['body'])) as JsonObject);

test('daemon.calendar_free: two calendars say when there is time, and the third that is silent is named', async (t) => {
  const x = await played(t);
  const { d, calendars, auth, next } = x;
  await x.calendar('google', sam);
  await x.calendar('microsoft', mia);
  await x.calendar('google', zoe);
  calendars.book(sam).put({ title: 'Plans', start: at('13:00'), end: at('14:00') });
  calendars.book(mia).put({ title: 'Dentist', start: at('15:00'), end: at('16:00') });
  for (const g of auth.google.grants) if (g.person.id === zoe.id) g.alive = false;
  next.push(
    () => use('calendar', 'free_busy', { from: `${DAY}T12:00`, to: `${DAY}T18:00` }),
    () => says('You are free at noon, at two and from four, as far as two of your calendars say.'),
  );
  const state = await d.ask(await d.thread(), 'Am I free tomorrow afternoon?');
  assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
  const facts = x.heard();
  for (const free of ['12:00–13:00', '14:00–15:00', '16:00–18:00']) assert.ok(facts.includes(free), free);
  assert.match(facts, /freeIsCertain\\*":false/);
  assert.match(facts, /zoe@home\.example|Google/);
  assert.deepEqual(calendars.writes(), []);
  assert.deepEqual(d.rows('SELECT id FROM actions'), []);
});

test('daemon.calendar_move: moving a meeting asks with before, after and who is told, and does it once', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', sam);
  const book = calendars.book(sam);
  const own = { address: sam.email, answer: 'accepted' as const };
  const event = book.put({ title: 'Offer', start: at('15:00'), end: at('15:30'), guests: [own, DANA] });
  const ask = (time: string): void =>
    void next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => use('calendar', 'update', { ...x.read(), changes: { start: { at: `${DAY}T${time}` } } }),
    );
  ask('16:00');
  assert.equal(
    await d.ask(await d.thread(), 'Move my 3 pm with Dana to four.'),
    'needs_owner',
    `${x.heard()}\n${d.lines.slice(-8).join('')}`,
  );
  const [card] = waiting(x);
  const shown = JSON.stringify(card);
  for (const part of ['15:00', '16:00', 'dana@firm.example']) assert.ok(shown.includes(part), part);
  assert.deepEqual(calendars.writes(), []);
  next.push(() => says('It is at four now, and Dana was told.'));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    [calendars.writes().length, event.start.at, event.end.at],
    [1, `${DAY}T16:00`, `${DAY}T16:30`],
  );
  assert.deepEqual(
    book.mails.map((m) => m.to),
    [DANA.address],
  );

  // Somebody else changes it while the owner reads the card: nothing is written, and the bot is told so.
  ask('17:00');
  assert.equal(await d.ask(await d.thread(), 'Make it five.'), 'needs_owner');
  book.change(book.shown(event), { place: 'Side street' });
  next.push(() => says('It was changed meanwhile, so I left it.'));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
  assert.match(x.heard(), /changed (?:meanwhile|since)/);
  assert.deepEqual([event.start.at, event.place], [`${DAY}T16:00`, 'Side street']);
  assert.equal(calendars.writes().filter((w) => w.status < 300).length, 1);
});

test('daemon.calendar_ordered: "put dinner with Sam in and invite him" is done as the owner has written it, and asks for anything else', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', mia);
  const SAM = 'sam@reed.example';
  d.store.tx((tx) =>
    d.host.port('people').ensure(tx, { space: 'personal' }, handleFrom(SAM), 'Sam Reed', 'owner'),
  );
  const date = Temporal.PlainDate.from(DAY).add({ days: 2 });
  const day = date.toLocaleString('en', { weekday: 'long' });
  const questions: string[] = [];
  /** The model that reads the order says yes, with the words that are the truth of the first message. */
  const reads = (notes?: string): Turn => {
    const asked = x.heard();
    questions.push(asked);
    const message = [...asked.matchAll(/^id: (\S+)$/gm)].at(-1)?.[1];
    const content = ['dinner with Sam', ...(notes === undefined ? [] : [notes])];
    const quoted = { act: 'Put', receivers: ['Sam'], content, time: 'now' };
    const event = { begins: [`on ${day} at 7`], invites: 'invite him' };
    return says(JSON.stringify({ ordered: true, message, ...quoted, ...event }));
  };
  function create(title: string, notes?: string): () => Turn {
    const start = { at: `${date.toString()}T19:00` };
    const fields = { title, start, attendees: ['Sam Reed'], ...(notes === undefined ? {} : { notes }) };
    return () => use('calendar', 'create', fields);
  }
  next.push(create('Dinner with Sam'), reads, () => says('It is in, and Sam is invited.'));
  const words = `Put dinner with Sam on ${day} at 7 and invite him`;
  assert.equal(
    await d.ask(await d.thread(), words),
    'succeeded',
    `${JSON.stringify(waiting(x))}\n${d.lines.slice(-8).join('')}`,
  );
  const { mails } = calendars.book(mia);
  assert.deepEqual(mails, [{ to: SAM, about: 'Dinner with Sam', what: 'invited' }]);
  assert.match(questions[0] ?? '', /<owner_said>\nid: \S+\nPut dinner with Sam/);
  assert.ok(!(questions[0] ?? '').includes(SAM), 'the model learns no address');

  next.push(create('dinner with Sam'), reads, () => says('Sam is invited.'));
  const marked = words.replace('dinner with Sam', '“dinner with Sam”');
  assert.equal(await d.ask(await d.thread(), marked), 'succeeded');
  assert.deepEqual(mails.at(-1), { to: SAM, about: 'dinner with Sam', what: 'invited' });

  const notes = 'Bring cake';
  const readNote = (): Turn => reads(notes);
  next.push(create('dinner with Sam', notes), readNote, () => says('Sam is invited.'));
  const detailed = marked.replace('and invite', `with notes: “${notes}” and invite`);
  assert.equal(await d.ask(await d.thread(), detailed), 'succeeded');
  assert.deepEqual(mails.at(-1), { to: SAM, about: 'dinner with Sam', what: 'invited' });

  // The same yes of the model, and the owner has not said that he is invited to it.
  next.push(create('Dinner with Sam and the band'), reads);
  assert.equal(await d.ask(await d.thread(), `${words}, and tell the band`), 'needs_owner');
  assert.equal(waiting(x).length, 1);
  assert.equal(mails.length, 3);
});

test('daemon.calendar_killed: killed right after the service took it, the next daemon finds the event and makes no other', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', sam);
  const thread = await d.thread();
  const first = await x.asProcess();
  calendars.after = async (one) => {
    if (one.method === 'GET') return;
    first.child.kill('SIGKILL');
    await first.ended;
  };
  next.push(
    () => use('calendar', 'create', { title: 'Gym', start: { at: `${DAY}T18:00` } }),
    () => says('The gym is in at six.'),
  );
  const { runId } = await d.phone.send(thread, 'Put the gym in at six.');
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  const gyms = (): number => calendars.book(sam).entries.filter((e) => e.title === 'Gym').length;
  assert.equal(gyms(), 1);

  const second = await x.asProcess();
  assert.equal(await d.settled(runId as string), 'succeeded', second.lines().slice(-8).join('\n'));
  second.child.kill('SIGKILL');
  await second.ended;
  assert.deepEqual([gyms(), calendars.writes().length], [1, 1], x.heard());
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
});

test('daemon.calendar_lost: the answer of the service is lost, and the event is looked for and found', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', sam);
  // The answer never comes back whole, so only a look at the calendar can say what became of it.
  calendars.losesNext = true;
  next.push(
    () => use('calendar', 'create', { title: 'Gym', start: { at: `${DAY}T18:00` } }),
    () => says('Done.'),
  );
  assert.equal(
    await d.ask(await d.thread(), 'Put the gym in at six.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const made = calendars.book(sam).entries.filter((e) => e.title === 'Gym');
  assert.equal(made.length, 1, x.heard());
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
  // The owner's own calendar, so nobody was asked. What is there now was perhaps changed since, so there is no Undo.
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'approval'").length, 0);
  assert.equal(
    d.rows("SELECT id FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'calendar_changed'").length,
    0,
  );
});

for (const p of ['google', 'microsoft'] as const)
  test(`daemon.calendar_taken: a deletion that the service has only taken is looked for before it is called done: ${p}`, async (t) => {
    const x = await played(t);
    const { d, calendars, next } = x;
    await x.calendar(p, sam);
    const event = calendars.book(sam).put({ title: 'Dentist', start: at('15:00'), end: at('16:00') });
    const looksAfter = (): number => {
      const all = calendars.asked;
      return all.slice(all.findLastIndex((a) => a.method !== 'GET') + 1).length;
    };
    calendars.acceptsNext = 'done';
    next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => use('calendar', 'delete', x.read()),
      () => {
        assert.ok(looksAfter() > 0, 'the bot goes on before anybody has looked');
        return says('The dentist is out.');
      },
    );
    assert.equal(
      await d.ask(await d.thread(), 'Take the dentist out.'),
      'succeeded',
      d.lines.slice(-8).join(''),
    );
    assert.deepEqual([event.gone, calendars.writes().length], [true, 1], x.heard());
    assert.deepEqual(
      d.rows('SELECT state, receipt_level, state_reason FROM actions').map((a) => Object.values(a)),
      [['confirmed', 'read_back', 'lookup']],
    );
    assert.match(x.heard(), /it was looked up since: it was done/);
    assert.deepEqual(waiting(x), []);
  });

for (const p of ['google', 'microsoft'] as const)
  test(`daemon.calendar_answer: an answer to an invitation is done once the calendar shows it: ${p}`, async (t) => {
    const x = await played(t);
    const { d, calendars, next } = x;
    await x.calendar(p, sam);
    const guests = [{ address: sam.email, answer: 'none' as const }];
    const event = calendars
      .book(sam)
      .put({ title: 'Lunch', start: at('12:00'), end: at('13:00'), by: DANA.address, guests });
    const invitation = (): JsonObject => {
      const { account = '', eventId = '' } = x.read();
      return { account, eventId, response: 'accepted' };
    };
    next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => use('calendar', 'respond', invitation()),
    );
    assert.equal(await d.ask(await d.thread(), 'I am coming to lunch.'), 'needs_owner', x.heard());
    // Google says something that nobody can read. Microsoft never says more than that it has it, and then cannot be read.
    if (p === 'google') calendars.garblesNext = true;
    let isTaken = false;
    calendars.after = (one) => {
      if (p === 'microsoft' && one.method === 'POST' && !isTaken) {
        isTaken = true;
        calendars.refuse({ status: 404, body: '{}' });
      }
      return Promise.resolve();
    };
    next.push(() => says('They know that you are coming.'));
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual([event.guests[0]?.answer, calendars.writes().length], ['accepted', 1], x.heard());
    assert.deepEqual(
      d.rows('SELECT state, receipt_level, state_reason FROM actions').map((a) => Object.values(a)),
      [['confirmed', 'read_back', 'lookup']],
    );
  });

for (const p of ['google', 'microsoft'] as const)
  test(`daemon.calendar_taken: a later update is read past the old appointment: ${p}`, async (t) => {
    const x = await played(t);
    const { d, calendars, next } = x;
    await x.calendar(p, sam);
    const event = calendars.book(sam).put({ title: 'Dentist', start: at('15:00'), end: at('16:00') });
    calendars.acceptsNext = 'later';
    let pending = false;
    calendars.after = (one) => {
      if (one.method === 'PATCH') pending = true;
      else if (pending && one.method === 'GET') {
        pending = false;
        calendars.release();
      }
      return Promise.resolve();
    };
    next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => use('calendar', 'update', { ...x.read(), changes: { title: 'Doctor' } }),
      () => says('The appointment says Doctor now.'),
    );
    assert.equal(await d.ask(await d.thread(), 'Rename Dentist to Doctor.'), 'succeeded', x.heard());
    assert.deepEqual([event.title, calendars.writes().length], ['Doctor', 1]);
    assert.deepEqual(
      d.rows('SELECT state, receipt_level, state_reason FROM actions').map((a) => Object.values(a)),
      [['confirmed', 'read_back', 'lookup']],
    );
  });

for (const after of ['cancelled', 'missing'])
  test(`daemon.calendar_answer: a decline stays open when the invitation is ${after}`, async (t) => {
    const x = await played(t);
    const { d, calendars, next } = x;
    await x.calendar('microsoft', sam);
    const guests = [{ address: sam.email, answer: 'none' as const }];
    const event = calendars
      .book(sam)
      .put({ title: 'Lunch', start: at('12:00'), end: at('13:00'), by: DANA.address, guests });
    next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => {
        const { account = '', eventId = '' } = x.read();
        return use('calendar', 'respond', { account, eventId, response: 'declined' });
      },
    );
    assert.equal(await d.ask(await d.thread(), 'Decline lunch.'), 'needs_owner', x.heard());
    calendars.acceptsNext = 'later';
    calendars.after = (one) => {
      if (one.method === 'POST') {
        if (after === 'missing') calendars.refuse({ status: 404, body: '{}' });
        else calendars.spoils = (_, body) => ({ ...body, isCancelled: true });
      }
      return Promise.resolve();
    };
    next.push(() => says('I cannot confirm the answer.'));
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'outcome_unknown', x.heard());
    const [row] = d.rows('SELECT id, state FROM actions');
    assert.deepEqual([row?.['state'], event.guests[0]?.answer], ['unconfirmed', 'none']);
    if (after === 'missing') {
      calendars.release();
      assert.equal((await d.host.port('effects').reconcile(String(row?.['id']))).state, 'confirmed');
      assert.equal(event.guests[0]?.answer, 'declined');
    }
    assert.equal(calendars.writes().length, 1);
  });

test('daemon.calendar_late_secret: a password that stood in an event goes out of what Undo had kept, and Undo says so', async (t) => {
  const VALUE = 'Heron#Lamp';
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', sam);
  const event = calendars
    .book(sam)
    .put({ title: 'Club', start: at('15:00'), end: at('16:00'), place: `Gate, then ${VALUE}` });
  next.push(
    () => use('calendar', 'list', { from: DAY, to: DAY }),
    () => use('calendar', 'update', { ...x.read(), changes: { location: 'Side street' } }),
    () => says('It is in the side street now.'),
    () => says('Kept.'),
  );
  assert.equal(
    await d.ask(await d.thread(), 'The club is in the side street.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.equal(event.place, 'Side street', x.heard());
  const kept = () => d.rows("SELECT position FROM cursors WHERE stream LIKE 'card:%'");
  assert.match(JSON.stringify(kept()), /Heron#Lamp/);
  const [notice] = d.rows(
    "SELECT id FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'calendar_changed'",
  );

  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.deepEqual(kept(), []);
  await assert.rejects(
    d.phone.change('POST', `/cards/${String(notice?.['id'])}/answer`, { answer: { action: 'undo' } }),
    { code: 'not_found' },
  );
  assert.equal(event.place, 'Side street');
});

test('daemon.calendar_people: Dana is found in the address book, and the owner joins and parts people on the phone', async (t) => {
  const x = await played(t, { spaces: ['personal', 'work'] });
  const { d, calendars, next } = x;
  await x.book('google', alex);
  calendars
    .book(alex)
    .people.push(
      { name: 'Kim Vale', mails: ['kim@firm.example'] },
      { name: 'K. Vale', phones: ['+12125550101'] },
    );
  next.push(
    () => use('contacts', 'search', { query: 'vale' }),
    () => says('Kim is at kim@firm.example.'),
  );
  assert.equal(await d.ask(await d.thread(), 'How do I reach Kim?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(x.heard(), /kim@firm\.example/);

  const { phone } = d;
  type One = { entityId: string; name: string; handles: { value: string }[] };
  const people = async (space: string): Promise<One[]> =>
    (await phone.call('GET', `/entities?space=${space}`))['people'] as unknown as One[];
  const all = await people('personal');
  assert.deepEqual(
    all.map((p) => p.name),
    ['K. Vale', 'Kim Vale'],
  );
  assert.deepEqual(await people('work'), []);
  const [other, kim] = all.map((p) => p.entityId) as [string, string];
  const body = { clientOpId: randomUUID(), from: other };
  const one = await phone.call('POST', `/entities/${kim}/merge`, body);
  assert.deepEqual(await phone.call('POST', `/entities/${kim}/merge`, body), one, 'the same tap again');
  assert.deepEqual(
    (await people('personal')).map((p) => p.handles.length),
    [2],
  );
  await phone.change('POST', `/entities/${kim}/voice`, { voice: null });
  await phone.change('POST', `/entities/${kim}/split`, { handles: ['+12125550101'] });
  assert.equal((await people('personal')).length, 2);
});

/** Three people of the space `personal`, each with a word of the owner, and the owner's phone. */
async function threeKnown(t: TestContext) {
  const { d } = await played(t);
  assert.equal(await d.host.need('voices'), 'ready');
  const people = d.host.port('people');
  const make = (name: string, addresses: string[], audience: string): string =>
    d.store.tx((tx) => {
      const [first = '', ...more] = addresses.map((a) => `${a}@post.example`);
      const made = people.ensure(tx, { space: 'personal' }, handleFrom(first), name, 'owner');
      const id = made?.entityId ?? assert.fail('this is the owner');
      for (const one of more) people.give(tx, id, handleFrom(one));
      tx.prepare('UPDATE entities SET audience = ?, audience_confirmed = 1 WHERE id = ?').run([audience, id]);
      return id;
    });
  const ids = {
    anna: make('Anna Lee', ['anna', 'anna.lee'], 'friend'),
    ben: make('Ben Berg', ['ben'], 'family'),
    cleo: make('Cleo Moss', ['cleo'], 'vendor'),
  };
  const post = (id: string, what: string, body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `/entities/${id}/${what}`, body);
  const list = async (): Promise<JsonObject[]> =>
    (await d.phone.call('GET', '/entities?space=personal'))['people'] as JsonObject[];
  /** As the list has them now. */
  const person = async (id: string): Promise<JsonObject> =>
    (await list()).find((p) => p['entityId'] === id) ?? assert.fail(`${id} is not in the list`);
  const parts = async (id: string, addresses: string[]): Promise<Record<'picked' | 'rest', JsonObject>> => {
    const handles = encodeURIComponent(JSON.stringify(addresses));
    return (await d.phone.call('GET', `/entities/${id}/parts?handles=${handles}`)) as unknown as Record<
      'picked' | 'rest',
      JsonObject
    >;
  };
  await post(ids.anna, 'voice', { voice: 'personal-friend' });
  await post(ids.ben, 'voice', { voice: 'personal-family' });
  return { d, ids, post, list, person, parts };
}
const seen = (...all: JsonObject[]): JsonObject => ({
  seen: all.map((p) => ({ entityId: p['entityId'] ?? '', state: p['state'] ?? '' })),
});
const wordsOf = ({ name, audience, voicePin }: JsonObject) => [name, audience, voicePin];

test('daemon.people_as_seen: what the owner says of people holds for those whom they had before them', async (t) => {
  const { ids, post, list, person } = await threeKnown(t);
  const { anna, ben, cleo } = ids;
  const [a, b] = [await person(anna), await person(ben)];
  /** Nothing happens, and the answer has whoever there is. */
  const isRefused = async (work: () => Promise<JsonObject>, present: string[]): Promise<void> => {
    const before = await list();
    await assert.rejects(work, (e) => {
      assert.ok(e instanceof Refused && e.code === 'conflict', String(e));
      const { people } = e.answer.body['details'] as { people: JsonObject[] };
      assert.deepEqual(
        people,
        present.map((id) => before.find((p) => p['entityId'] === id)),
      );
      return true;
    });
    assert.deepEqual(await list(), before);
  };

  // On another device Ben was joined to Cleo in the meantime.
  await post(cleo, 'merge', { from: ben });
  await isRefused(() => post(anna, 'merge', { from: ben, ...seen(a, b) }), [anna, cleo]);
  await isRefused(() => post(ben, 'voice', { voice: null, ...seen(b) }), [cleo]);
  await isRefused(() => post(cleo, 'split', { handles: ['ben@post.example'], ...seen(b) }), [cleo]);
  // Whoever is left out was not seen.
  await isRefused(() => post(anna, 'merge', { from: cleo, ...seen(a) }), [anna, cleo]);

  // One word of the owner is enough to be another one.
  await post(anna, 'voice', { voice: 'personal-neutral', ...seen(a) });
  await isRefused(() => post(anna, 'voice', { voice: null, ...seen(a) }), [anna]);
  const addresses = ['anna.lee@post.example'];
  await isRefused(() => post(anna, 'split', { handles: addresses, ...seen(a) }), [anna]);

  // As they are now it is done, and an app that names nobody is served as before.
  await post(anna, 'split', { handles: addresses, ...seen(await person(anna)) });
  const both = await post(anna, 'merge', { from: cleo, ...seen(await person(anna), await person(cleo)) });
  assert.equal((both['handles'] as unknown[]).length, 3);
  await post(anna, 'voice', { voice: null });
});

test('daemon.people_given_back: a split gives both what they had, whichever of them is picked, and the owner reads it before', async (t) => {
  const { d, ids, post, person, parts } = await threeKnown(t);
  const { anna, ben } = ids;
  const [own, theirs] = [['anna@post.example', 'anna.lee@post.example'], ['ben@post.example']];
  for (const picked of [theirs, own]) {
    const one = await post(anna, 'merge', { from: ben });
    assert.deepEqual(wordsOf(one), ['Anna Lee', null, null], 'neither of two answers holds');
    const said = await parts(anna, picked);
    const other = await post(anna, 'split', { handles: picked, ...seen(await person(anna)) });
    assert.equal(other['entityId'], ben);
    const [a, b] = [await person(anna), await person(ben)];
    assert.deepEqual(wordsOf(a), ['Anna Lee', 'friend', 'personal-friend']);
    assert.deepEqual(wordsOf(b), ['Ben Berg', 'family', 'personal-family']);
    // A page before the split has no `kind` and no `state`.
    const now = [a, b].map((p) => Object.fromEntries(Object.keys(said.picked).map((key) => [key, p[key]])));
    assert.deepEqual(picked === own ? [said.picked, said.rest] : [said.rest, said.picked], now);
  }

  // An address that came after the join was of neither, so it goes where the owner puts it.
  await post(anna, 'merge', { from: ben });
  const late = 'late@post.example';
  d.store.tx((tx) => d.host.port('people').give(tx, anna, handleFrom(late)));
  const values = (p: JsonObject): string[] =>
    (p['handles'] as { value: string }[]).map((h) => h.value).sort();
  const said = await parts(anna, [...theirs, late]);
  assert.deepEqual([values(said.picked), values(said.rest)], [[...theirs, late], own.toSorted()]);
  assert.deepEqual([wordsOf(said.picked)[0], said.picked['entityId']], ['Ben Berg', ben]);
  // Nobody was made of this one alone, so nothing is known of them, and the page says no more than that.
  const alone = await parts(anna, [late]);
  assert.deepEqual([alone.picked['entityId'], ...wordsOf(alone.picked).slice(1)], [undefined, null, null]);
  await post(anna, 'split', { handles: [...theirs, late] });
  assert.deepEqual(
    [values(await person(ben)), values(await person(anna))],
    [[...theirs, late], own.toSorted()],
  );
});

test('daemon.calendar_names: the phone reads where a name comes from and which one will stand, and firms beside the people', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.book('google', alex);
  calendars
    .book(alex)
    .people.push(
      { name: 'Kim Vale', mails: ['kim@firm.example'] },
      { name: 'K. Vale', phones: ['+12125550101'] },
    );
  next.push(
    () => use('contacts', 'search', { query: 'vale' }),
    () => says('Kim is at kim@firm.example.'),
  );
  assert.equal(await d.ask(await d.thread(), 'How do I reach Kim?'), 'succeeded', d.lines.slice(-8).join(''));
  const read = async (more = ''): Promise<{ people: JsonObject[]; others: JsonObject[] }> =>
    (await d.phone.call('GET', `/entities?space=personal${more}`)) as unknown as {
      people: JsonObject[];
      others: JsonObject[];
    };
  const { people } = await read();
  assert.deepEqual(
    people.map((p) => [p['name'], p['nameFrom'], p['joined']]),
    [
      ['K. Vale', 'address_book', undefined],
      ['Kim Vale', 'address_book', undefined],
    ],
  );
  const [other, kim] = people.map((p) => p['entityId']) as [string, string];
  const beside = async (): Promise<unknown[]> =>
    (await read(`&into=${kim}`)).people.map((p) => [p['name'], p['nameFrom'], p['joined']]);
  assert.deepEqual(await beside(), [
    ['K. Vale', 'address_book', { name: 'Kim Vale', because: 'first' }],
    ['Kim Vale', 'address_book', undefined],
  ]);

  // No way of the owner makes such rows yet: a name of their own, a firm, and a place of which nothing is written down.
  const [firm, place] = ['1', '2'].map((n) => `ent_${n.padStart(26, '0')}`) as [string, string];
  d.store.tx((tx) => {
    tx.prepare("UPDATE entities SET origin = 'owner' WHERE id = ?").run([other]);
    const add = tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
       VALUES (?, 'personal', ?, ?, '[]', 0, ?, '{}', 1)`,
    );
    add.run([firm, 'org', 'Vale and Sons', 'imported']);
    add.run([place, 'place', 'The old mill', 'system']);
  });
  assert.deepEqual((await read()).others, [
    { entityId: place, kind: 'place', name: 'The old mill' },
    { entityId: firm, kind: 'org', name: 'Vale and Sons', nameFrom: 'address_book' },
  ]);
  assert.deepEqual(
    (await read('&q=sons')).others.map((o) => o['entityId']),
    [firm],
  );
  await assert.rejects(d.phone.change('POST', `/entities/${kim}/merge`, { from: firm }), {
    code: 'not_found',
  });
  await assert.rejects(d.phone.change('POST', `/entities/${firm}/voice`, { voice: null }), {
    code: 'not_found',
  });

  assert.deepEqual((await beside())[0], ['K. Vale', 'owner', { name: 'K. Vale', because: 'source' }]);
  await d.phone.change('POST', `/entities/${kim}/merge`, { from: other });
  assert.deepEqual(
    (await read()).people.map((p) => [p['name'], p['nameFrom']]),
    [['K. Vale', 'owner']],
  );
});

test('daemon.calendar_audience: a bot suggests who somebody is, and it holds once the owner says yes', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  assert.equal(await d.host.need('voices'), 'ready');
  await x.book('google', sam);
  calendars.book(sam).people.push({ name: 'Kim Vale', mails: ['kim@firm.example'] });
  const entityId = (): string => /ent_\w+/.exec(x.heard())?.[0] ?? '';
  next.push(
    () => use('contacts', 'search', { query: 'kim' }),
    () =>
      use('contacts', 'set_audience_proposal', {
        ...{ entityId: entityId(), audience: 'friend' },
        reason: 'the owner calls them a friend',
      }),
    () => says('I have put it to you.'),
  );
  assert.equal(
    await d.ask(await d.thread(), 'Kim is a friend of mine.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const kim = async (): Promise<JsonObject | undefined> =>
    ((await d.phone.call('GET', '/entities?space=personal'))['people'] as JsonObject[])[0];
  assert.deepEqual([(await kim())?.['audience'], (await kim())?.['audienceConfirmed']], [null, false]);
  const [asked, ...more] = (await d.phone.call('GET', '/proposals'))['proposals'] as JsonObject[];
  assert.deepEqual([asked?.['kind'], more], ['audience', []], x.heard());
  await d.phone.change('POST', `/proposals/${asked?.['id'] as string}/resolve`, { decision: 'accept' });
  assert.deepEqual([(await kim())?.['audience'], (await kim())?.['audienceConfirmed']], ['friend', true]);
});

test('daemon.calendar_suite: beside a mail that works a calendar is added, and a refused address book takes nothing with it', async (t) => {
  const x = await played(t);
  const { d, auth, next } = x;
  const mails = new FakeMail(x.web, systemClock, auth);
  mails.box(sam).put({ id: 'm-1', subject: 'Tickets', text: 'The tickets are in the drawer.' });
  assert.equal(await d.host.need('mail'), 'ready', d.lines.slice(-8).join(''));
  const { suite } = await connectOn(d, { auth }, 'google', sam);
  const view = async (): Promise<ConnectionView> => {
    const { accounts } = (await d.phone.call('GET', '/accounts')) as unknown as AccountsAnswer;
    return accounts.find((a) => a.id === suite) ?? assert.fail('the list has no such account');
  };
  const words = async (): Promise<Record<string, string>> =>
    Object.fromEntries(((await view()).parts ?? []).map((p) => [p.service, p.words]));
  const { canAdd = [] } = await view();
  assert.ok(canAdd.includes('google_calendar') && canAdd.includes('google_contacts'), canAdd.join());

  for (const service of ['google_calendar', 'google_contacts'])
    await d.phone.change('POST', '/accounts', { service, suite, space: 'personal' });
  assert.equal((await words())['google_mail'], 'working', 'the mail goes on meanwhile');
  const part = (await view()).parts?.find((p) => p.service === 'google_calendar')?.id ?? '';
  const redirect = { kind: 'loopback', port: 49391 };
  const { url } = (await d.phone.change('POST', `/accounts/${part}/oauth/start`, {
    redirect,
  })) as unknown as OAuthStart;
  // The owner takes the hook out at the address book, on Google's own page.
  const scopes = new URL(url).searchParams.get('scope')?.split(' ') ?? [];
  const untick = scopes.filter((s) => s.includes('contacts'));
  await d.phone.change(
    'POST',
    `/accounts/${part}/oauth/finish`,
    auth.google.consent(url, { as: sam, untick }),
  );
  const after = await words();
  assert.deepEqual(
    [after['google_mail'], after['google_calendar'], after['google_contacts']],
    ['working', 'working', 'needs_you'],
  );

  x.calendars.book(sam).put({ title: 'Theatre', start: at('19:00') });
  next.push(
    () => use('calendar', 'list', { from: DAY, to: DAY }),
    () => use('mail', 'search', { query: { text: 'tickets' } }),
    () => says('The theatre is at seven, and the tickets are in the drawer.'),
  );
  assert.equal(await d.ask(await d.thread(), 'When is the theatre, and where are the tickets?'), 'succeeded');
  const all = d.script.seen.map(textOf).join('\n');
  assert.ok(all.includes('Theatre') && all.includes('drawer'), x.heard());
});

test('daemon.calendar_ordered: both names in an invitation count as guests', async (t) => {
  const x = await played(t);
  const { d, calendars, next } = x;
  await x.calendar('google', mia);
  d.store.tx((tx) => {
    const people = d.host.port('people');
    people.ensure(tx, { space: 'personal' }, handleFrom('tom@reed.example'), 'Tom Reed', 'owner');
    people.ensure(tx, { space: 'personal' }, handleFrom('anna@holt.example'), 'Anna Holt', 'owner');
  });
  const date = Temporal.PlainDate.from(DAY).add({ days: 2 });
  const day = date.toLocaleString('en', { weekday: 'long' });
  next.push(
    () =>
      use('calendar', 'create', {
        title: 'Dinner',
        start: { at: `${date.toString()}T19:00` },
        attendees: ['Tom Reed'],
        notes: 'Anna',
      }),
    () => {
      const message = [...x.heard().matchAll(/^id: (\S+)$/gm)].at(-1)?.[1];
      const quoted = { act: 'Invite', receivers: ['Tom'], content: ['dinner', 'Anna'], time: 'now' };
      const event = { begins: [`on ${day} at 7`], invites: 'Invite Tom' };
      return says(JSON.stringify({ ordered: true, message, ...quoted, ...event }));
    },
    () => says('Done.'),
  );
  assert.equal(await d.ask(await d.thread(), `Invite Tom and Anna to dinner on ${day} at 7.`), 'needs_owner');
  assert.equal(waiting(x).length, 1);
  assert.deepEqual([calendars.writes(), calendars.book(mia).mails], [[], []]);
});

// The first read after the write takes the whole retry window on the daemon's clock.
function delayFirstLook({ calendars, d }: CalendarDaemon): void {
  calendars.before = () => {
    if (calendars.asked.at(-2)?.method === 'PATCH') d.later(31_000);
    return Promise.resolve();
  };
}

for (const reply of ['cancelled', 'unchanged'])
  test(`daemon.calendar_proof: Google echoes a decline but the invitation is ${reply}`, async (t) => {
    const x = await played(t);
    const { d, calendars, next } = x;
    await x.calendar('google', sam);
    const guests = [{ address: sam.email, answer: 'none' as const }];
    calendars.book(sam).put({ title: 'Lunch', start: at('12:00'), by: DANA.address, guests });
    delayFirstLook(x);
    let old = '';
    next.push(
      () => use('calendar', 'list', { from: DAY, to: DAY }),
      () => {
        const { account = '', eventId = '', version } = x.read();
        assert.ok(typeof version === 'string' && version.length > 0);
        old = version;
        return use('calendar', 'respond', { account, eventId, response: 'declined' });
      },
    );
    assert.equal(await d.ask(await d.thread(), 'Decline lunch.'), 'needs_owner', x.heard());
    let sent = false;
    calendars.spoils = (one, body) => {
      if (one.method === 'PATCH') sent = true;
      if (!sent || body['summary'] !== 'Lunch') return body;
      return reply === 'cancelled' ? { ...body, status: 'cancelled' } : { ...body, etag: old };
    };
    next.push(() => says('I cannot confirm the answer.'));
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'outcome_unknown', x.heard());
    const [row] = d.rows('SELECT id, state FROM actions');
    assert.equal(row?.['state'], 'unconfirmed');
    calendars.spoils = null;
    assert.equal((await d.host.port('effects').reconcile(String(row?.['id']))).state, 'confirmed');
    assert.equal(calendars.writes().length, 1);
  });

for (const p of ['google', 'microsoft'] as const)
  for (const reply of ['partial', 'absent', 'partial on lookup'])
    test(`daemon.calendar_proof: removing all guests needs a complete list, even on lookup: ${p} ${reply}`, async (t) => {
      const x = await played(t);
      const { d, calendars, next } = x;
      await x.calendar(p, sam);
      calendars.book(sam).put({ title: 'Lunch', start: at('12:00'), guests: [DANA] });
      next.push(
        () => use('calendar', 'list', { from: DAY, to: DAY }),
        () => use('calendar', 'update', { ...x.read(), changes: { attendees: [] } }),
      );
      assert.equal(await d.ask(await d.thread(), 'Remove all guests from lunch.'), 'needs_owner', x.heard());
      let sent = false;
      delayFirstLook(x);
      calendars.losesNext = reply === 'partial on lookup';
      let complete = false;
      calendars.spoils = (one, body) => {
        if (one.method === 'PATCH') sent = true;
        if (!sent || (body['summary'] ?? body['subject']) !== 'Lunch') return body;
        if (complete) return { ...body, attendees: [] };
        if (reply === 'absent') {
          const copy = { ...body };
          delete copy['attendees'];
          return copy;
        }
        return p === 'google'
          ? { ...body, attendees: [], attendeesOmitted: true }
          : { ...body, attendees: [{}] };
      };
      next.push(() => says('The guest list is not clear yet.'));
      assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'outcome_unknown', x.heard());
      const [row] = d.rows('SELECT id, state FROM actions');
      assert.equal(row?.['state'], 'unconfirmed');
      const look = () => d.host.port('effects').reconcile(String(row?.['id']));
      assert.equal((await look()).state, 'unconfirmed');
      complete = true;
      assert.equal((await look()).state, 'confirmed');
      assert.equal(calendars.writes().length, 1);
    });
