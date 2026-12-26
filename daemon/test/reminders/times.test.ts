import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSaid, type SaidTime } from '../../src/reminders/checked.ts';
import { usualParts } from '../../src/reminders/dayparts.ts';
import type { DayParts } from '../../src/reminders/form.ts';
import { bareTurned, dayTimed, partMoved } from '../../src/reminders/learn.ts';
import { fullTime, fullWhen, otherHalf } from '../../src/reminders/line.ts';

const ZONE = 'Europe/Berlin';
const NOW = Temporal.PlainDateTime.from('2027-01-18T14:00').toZonedDateTime(ZONE).epochMilliseconds;

test('reminders.line_full: no time can be two, and a midnight names both days', () => {
  assert.deepEqual(
    [0, 4 * 60, 9 * 60 + 5, 12 * 60, 14 * 60, 19 * 60, 23 * 60].map((m) => fullTime(m, '12h')),
    [
      ...['12:00 at night', '4:00 at night', '9:05 in the morning', '12:00 in the afternoon'],
      ...['2:00 in the afternoon', '7:00 in the evening', '11:00 at night'],
    ],
  );
  const today = Temporal.PlainDate.from('2027-01-18');
  const on = (at: string, form: '24h' | '12h' = '24h') =>
    fullWhen(Temporal.PlainDateTime.from(at), form, today);
  assert.equal(on('2027-01-22T14:00'), 'Friday, 22 January, 14:00');
  assert.equal(on('2027-01-22T14:00', '12h'), 'Friday, 22 January, 2:00 in the afternoon');
  assert.equal(on('2027-01-22T00:00'), 'midnight from Thursday to Friday, 22 January');
  assert.equal(on('2028-01-22T09:00'), 'Saturday, 22 January 2028, 09:00');
  assert.deepEqual(otherHalf({ hour: 2, minute: 0, took: 'pm', why: 'table' }, '12h'), {
    ...{ time: '02:00', label: '2:00 at night instead' },
  });
});

test('reminders.learn: three corrections alike move a part, two do not, and one outside the window counts nothing', () => {
  const step = (parts: DayParts, time: string) => partMoved(parts, 'morning', time);
  const one = step(usualParts(), '07:05');
  const out = step(one.parts, '18:00');
  assert.deepEqual(out.parts, one.parts, 'he changed his mind, not the meaning of the word');
  const two = step(out.parts, '07:00');
  assert.equal(two.learned, undefined);
  const three = step(two.parts, '07:20');
  assert.deepEqual(three.learned, { part: 'morning', time: '07:00' });
  assert.equal(three.parts.times.morning, '07:00');
  const apart = step(step(step(usualParts(), '06:00').parts, '07:00').parts, '09:00');
  assert.equal(apart.learned, undefined);
});

test('reminders.learn: a bare hour turned three times in a row, and a day alone by its space', () => {
  let parts = usualParts();
  for (const isTurned of [true, true, false, true, true]) parts = bareTurned(parts, 5, isTurned).parts;
  assert.deepEqual(parts.otherHalf, [], 'one that was left as it was begins the count anew');
  const taught = bareTurned(parts, 5, true);
  assert.deepEqual([taught.learned, taught.parts.otherHalf], [{ hour: 5 }, [5]]);
  let alone = usualParts();
  for (const time of ['09:30', '09:40']) alone = dayTimed(alone, 'work', time).parts;
  const last = dayTimed(alone, 'work', '09:20');
  assert.deepEqual(
    [last.learned, last.parts.dayAlone],
    [{ alone: 'work', time: '09:30' }, { work: '09:30' }],
  );
});

test('reminders.checked_form: a form with a wrong hour, weekday, month or number, or in the past, is not made', () => {
  const check = (said: SaidTime, message = said.words) =>
    checkSaid(said, { message, now: NOW, zone: ZONE, parts: usualParts(), space: 'personal' });
  const german = { hour: 9, bare: true, day: '2027-01-22', words: 'am Freitag um 9' };
  assert.deepEqual(check(german, 'Erinnere mich am Freitag um 9 an den Zahnarzt'), {
    ...{ at: '2027-01-22T09:00', bare: { hour: 9, minute: 0, took: 'am', why: 'table' } },
    readAs: 'hour:9:am',
  });
  const half = check({ hour: 6, minute: 30, bare: true, words: 'um halb sieben' });
  assert.equal('at' in half && half.at, '2027-01-18T18:30');
  const spanish = check({ hour: 17, bare: false, day: '2027-01-22', words: 'el viernes a las 17' });
  assert.deepEqual(spanish, { at: '2027-01-22T17:00' });
  const unsure = (said: SaidTime, message?: string) => {
    const c = check(said, message);
    return 'unsure' in c ? c.unsure : null;
  };
  assert.equal(unsure({ ...german, hour: 8 }), 'number');
  assert.equal(unsure({ ...german, day: '2027-01-21' }), 'weekday');
  assert.equal(unsure({ hour: 9, bare: false, day: '2027-04-03', words: 'el 3 de marzo a las 9' }), 'month');
  assert.equal(unsure({ ...german, words: 'am Freitag um 9 für 45 Minuten' }), 'number');
  assert.equal(unsure({ hour: 9, bare: false, day: '2027-01-18', words: 'heute um 9' }), 'past');
  assert.equal(unsure(german, 'Erinnere mich an den Zahnarzt'), 'words', 'words that the owner never wrote');
});
