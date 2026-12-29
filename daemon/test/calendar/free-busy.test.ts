import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { busyRef } from '../../src/connections/registry.ts';
import { calendarStart, factsOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { no } from '../support/fake-calendar/google.ts';

const at = (day: string, time: string) => ({ at: `${day}T${time}`, zone: 'Europe/Vienna' });
const whens = (all: unknown): string[] => (all as JsonObject[]).map((s) => s['when'] as string);
const guest = { address: sam.email, answer: 'none' as const };

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.free_busy, what takes time and what does not: ${p}`, async (t) => {
    const x = await calendarStart(t);
    const id = await x.link(p, sam);
    const book = x.book(sam);
    const kim = book.calendar({
      name: 'Kim',
      id: 'kim@firm.example',
      role: 'reader',
      owner: 'kim@firm.example',
    });
    const day = '2027-01-18';
    book.put({ start: at(day, '09:30'), end: at(day, '10:30') });
    book.put({ start: at(day, '10:00'), end: at(day, '11:00') });
    book.put({ start: at(day, '12:00'), end: at(day, '13:00'), free: true });
    const by = 'dana@firm.example';
    book.put({ start: at(day, '13:00'), by, guests: [{ ...guest, answer: 'declined' }] });
    book.put({ start: at(day, '14:00'), end: at(day, '14:15'), by, guests: [guest] });
    book.put({ start: at(day, '15:00'), gone: true });
    book.put({ start: at(day, '16:00'), calendar: kim.id });
    const said = await x.alone('free_busy', { from: day, to: day });
    const one = factsOf(said);
    // It tells when the owner is free and nothing of what they do, and is known by that.
    assert.deepEqual(said.labels?.privateSources, [busyRef(id)]);
    assert.deepEqual(whens(one['busy']), ['Mon 2027-01-18 09:30–11:00', 'Mon 2027-01-18 14:00–14:15']);
    assert.deepEqual(whens(one['free']), [
      ...['Mon 2027-01-18 09:00–09:30', 'Mon 2027-01-18 11:00–14:00', 'Mon 2027-01-18 14:15–18:00'],
    ]);
    assert.deepEqual([one['incomplete'], one['freeIsCertain']], [[], undefined]);
    // A whole day takes the whole day.
    book.put({ start: { date: '2027-01-19' }, end: { date: '2027-01-20' } });
    const two = factsOf(await x.alone('free_busy', { from: '2027-01-19', to: '2027-01-19' }));
    assert.deepEqual(two['free'], []);
  });

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.free_busy, an hour with Anna next week: ${p}`, async (t) => {
    const x = await calendarStart(t);
    const id = await x.link(p, sam);
    const book = x.book(sam);
    book.put({ start: at('2027-01-18', '09:00'), end: at('2027-01-18', '15:30') });
    const z = (text: string): number => Date.parse(`${text}:00+01:00`);
    book.others.set('anna@firm.example', [
      { start: z('2027-01-18T15:00'), end: z('2027-01-18T16:45') },
      { start: z('2027-01-19T09:00'), end: z('2027-01-19T11:00') },
    ]);
    const week = { from: '2027-01-18', to: '2027-01-22', minMinutes: 60 };
    const both = await x.alone('free_busy', { ...week, with: ['Anna@firm.example'] });
    // What Anna lets the owner see is not the owner's to tell.
    assert.deepEqual(both.labels?.privateSources, [id]);
    const said = factsOf(both);
    assert.deepEqual(whens(said['free']).slice(0, 2), [
      ...['Mon 2027-01-18 16:45–18:00', 'Tue 2027-01-19 11:00–18:00'],
    ]);
    // Somebody who shows nothing is never taken for free.
    const hidden = factsOf(await x.alone('free_busy', { ...week, with: ['kim@firm.example'] }));
    assert.equal(hidden['freeIsCertain'], false);
    assert.equal(hidden['free'], undefined);
    assert.ok(whens(hidden['maybeFree']).length > 0);
    assert.match(JSON.stringify(hidden['incomplete']), /kim@firm\.example does not let the owner see/);
  });

test('calendar.free_busy, two accounts, and one that does not answer is named and never counted as free', async (t) => {
  const x = await calendarStart(t);
  const mia = { ...sam, id: 'person-9', email: 'mia@home.example' };
  await x.link('google', sam);
  await x.link('microsoft', mia);
  x.book(sam).put({ start: at('2027-01-18', '09:00'), end: at('2027-01-18', '12:00') });
  x.book(mia).put({ start: at('2027-01-18', '13:00'), end: at('2027-01-18', '14:00') });
  const day = { from: '2027-01-18', to: '2027-01-18' };
  const all = factsOf(await x.alone('free_busy', day));
  assert.deepEqual(whens(all['free']), ['Mon 2027-01-18 12:00–13:00', 'Mon 2027-01-18 14:00–18:00']);
  x.calendars.refuse(no(403, 'forbidden'), { when: /calendarList$/ });
  const part = factsOf(await x.alone('free_busy', day));
  assert.equal(part['freeIsCertain'], false);
  assert.deepEqual([part['free'], whens(part['maybeFree']).length > 0], [undefined, true]);
  assert.equal((part['incomplete'] as string[]).length, 1);
});

test('calendar.free_busy, an evening that is asked about by its hours is looked at whole', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  x.book(sam).put({ start: at('2027-01-21', '18:00'), end: at('2027-01-21', '19:00') });
  const free = async (from: string, to: string): Promise<string[]> =>
    whens(factsOf(await x.alone('free_busy', { from, to }))['free']);
  assert.deepEqual(await free('2027-01-21T18:00', '2027-01-21T23:00'), ['Thu 2027-01-21 19:00–23:00']);
  assert.deepEqual(await free('2027-01-21T20:00', '2027-01-21'), [
    'Thu 2027-01-21 20:00–Fri 2027-01-22 00:00',
  ]);
  // Over more than a day nobody means the night between.
  assert.deepEqual(await free('2027-01-21T17:00', '2027-01-22T10:00'), [
    ...['Thu 2027-01-21 17:00–18:00', 'Fri 2027-01-22 09:00–10:00'],
  ]);
});

test('calendar.free_busy, one of the other calendars of somebody says when they are busy and never when they are free', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  const book = x.book(sam);
  const side = book.calendar({ name: 'Choir of Kim', role: 'reader', owner: 'kim@firm.example' });
  const day = '2027-01-18';
  book.put({ start: at(day, '09:00'), end: at(day, '11:00'), calendar: side.id });
  const args = { from: day, to: day, with: ['kim@firm.example'] };
  const part = factsOf(await x.alone('free_busy', args));
  assert.deepEqual([part['free'], part['freeIsCertain']], [undefined, false]);
  assert.match(JSON.stringify(part['incomplete']), /whole time whether kim@firm\.example is busy/);
  // The service says all of it: both count.
  const z = (time: string): number => Date.parse(`${day}T${time}:00+01:00`);
  book.others.set('kim@firm.example', [{ start: z('12:00'), end: z('13:00') }]);
  const all = factsOf(await x.alone('free_busy', args));
  assert.ok(whens(all['busy']).includes(`Mon ${day} 09:00–11:00`));
  assert.deepEqual(whens(all['free']), [`Mon ${day} 11:00–12:00`, `Mon ${day} 13:00–18:00`]);
});

for (const p of ['google', 'microsoft'] as const)
  test(`calendar.free_busy, the free time of somebody is certain only when all that is shown of them was read: ${p}`, async (t) => {
    const x = await calendarStart(t);
    await x.link(p, sam);
    const [book, day, kim] = [x.book(sam), '2027-01-18', 'kim@firm.example'];
    const z = (time: string): number => Date.parse(`${day}T${time}:00+01:00`);
    book.others.set(kim, [{ start: z('12:00'), end: z('13:00') }]);
    book.calendar({ name: 'Choir of Kim', role: 'reader', owner: kim });
    const ask = async (): Promise<JsonObject> =>
      factsOf(await x.alone('free_busy', { from: day, to: day, with: [kim] }));
    assert.deepEqual(whens((await ask())['free']), [`Mon ${day} 09:00–12:00`, `Mon ${day} 13:00–18:00`]);
    // One of the calendars that they show cannot be read, whatever the service says of the others.
    const events = p === 'google' ? /cal1.*events$/ : /cal1.*calendarView$/;
    x.calendars.spoils = (one, body) =>
      events.test(one.path) ? { ...body, items: null, value: null } : body;
    const part = await ask();
    x.calendars.spoils = null;
    assert.deepEqual([part['free'], part['freeIsCertain']], [undefined, false]);
    assert.ok(whens(part['busy']).includes(`Mon ${day} 12:00–13:00`), 'and what is known still counts');
    assert.equal((await ask())['freeIsCertain'], undefined, 'and once it is read again it is certain');
  });
