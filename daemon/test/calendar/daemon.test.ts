import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer, ConnectionView, JsonObject, OAuthStart } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { type CalendarDaemon, calendarDaemon } from '../support/calendar-daemon.ts';
import { alex, sam } from '../support/fake-auth/profiles.ts';
import { FakeMail } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { connectOn } from '../support/mail-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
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
