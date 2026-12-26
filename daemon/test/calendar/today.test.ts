import assert from 'node:assert/strict';
import { test } from 'node:test';
import { todaySection } from '../../src/connectors/calendar/today.ts';
import { ZONE, calendarStart } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { no } from '../support/fake-calendar/google.ts';

const at = (time: string, day = '2027-01-15') => ({ at: `${day}T${time}`, zone: ZONE });

test('brief.today: the events of the day with place, people and what clashes, and nothing of the other space', async (t) => {
  const x = await calendarStart(t);
  const mia = { ...sam, id: 'person-9', email: 'mia@home.example' };
  const zoe = { ...sam, id: 'person-8', email: 'zoe@home.example' };
  const accounts = [await x.link('google', sam), await x.link('microsoft', mia)];
  const other = await x.link('google', zoe, { space: 'personal' });
  const [one, two] = [x.book(sam), x.book(mia)];
  const guests = [{ address: 'dana@firm.example', name: 'Dana', answer: 'accepted' as const }];
  one.put({ title: 'Plans', start: at('10:00'), end: at('11:00'), place: 'Main street', guests });
  two.put({ title: 'Dentist', start: at('10:30'), end: at('11:30') });
  one.put({ title: 'Over', start: at('08:00'), end: at('08:30') });
  one.put({ title: 'Tomorrow', start: at('10:00', '2027-01-16') });
  one.put({ title: 'Holiday', start: { date: '2027-01-15' }, end: { date: '2027-01-16' }, free: true });
  one.put({
    ...{ title: 'Not going', start: at('10:00'), by: 'dana@firm.example' },
    guests: [{ address: sam.email, answer: 'declined' }],
  });
  x.book(zoe).put({ title: 'Of the other space', start: at('12:00') });
  const today = todaySection({ calendar: x.port('calendar').connector });
  const { items, accounts: from } = await today('work', x.clock.now());
  // With one of them the card is forgotten too.
  assert.deepEqual([...from].sort(), accounts.sort());
  assert.deepEqual(
    items.map((i) => [i.title, i.summary]),
    [
      ['Holiday', 'all day'],
      ['Plans', `10:00–11:00 (${ZONE}) · Main street · with Dana · at the same time as “Dentist”`],
      ['Dentist', `10:30–11:30 (${ZONE}) · at the same time as “Plans”`],
    ],
  );
  const personal = await today('personal', x.clock.now());
  assert.deepEqual(
    [personal.items.map((i) => i.title), personal.accounts],
    [['Of the other space'], [other]],
  );

  // Twelve at the most, and an account that is silent is named.
  for (let n = 0; n < 14; n += 1) two.put({ title: `More ${n}`, start: at('15:00') });
  x.calendars.refuse(no(403, 'forbidden'), { when: /calendarList$/ });
  const { items: many } = await today('work', x.clock.now());
  assert.equal(many.length, 14);
  assert.match(many.at(-2)?.title ?? '', /^\d+ more$/);
  assert.match(many.at(-1)?.summary ?? '', /^Not read whole: /);
});
