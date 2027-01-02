import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namesThemself, namesTime } from '../../src/calls/answer/stated.ts';

// What a caller has to have said before an appointment of theirs is touched: read by code, in their own words.

const zone = 'America/New_York';
const at = (time: string): number => Temporal.ZonedDateTime.from(`${time}[${zone}]`).epochMilliseconds;
/** A Monday. */
const now = at('2027-01-04T09:00');
/** Tuesday at ten in the morning. */
const VISIT = { at: at('2027-01-05T10:00'), zone, now };

test('stated.name: only who calls themselves by the whole name has said it', () => {
  for (const said of [
    'This is Ash Bell.',
    "Hi, I'm Ash Bell, and I have a visit.",
    'Hello, my name is Ash Bell. Can we move it?',
    'Ash Bell.',
    'Yes, Ash Bell speaking.',
    'this is ash bell',
  ])
    assert.ok(namesThemself(['Hello?', said], 'Ash Bell'), said);
  for (const said of [
    'Can we move my visit?',
    'This is Ash.',
    "This is Ash Bell's wife.",
    'This is Ash Bellamy.',
    'Could I speak to Ash Bell?',
    'Ash Bell, please.',
    'This is Kim Vale, calling for Ash Bell.',
  ])
    assert.ok(!namesThemself([said], 'Ash Bell'), said);
  assert.ok(!namesThemself(['This is Ash.'], 'Ash'), 'half a name is nobody');
  assert.ok(!namesThemself([], 'Ash Bell'));
});

const says = (said: readonly string[], visit = VISIT): void =>
  assert.notEqual(namesTime(said, visit), null, `it is said: ${said.join(' | ')}`);
const saysNot = (said: readonly string[], visit = VISIT): void =>
  assert.equal(namesTime(said, visit), null, `it is not said: ${said.join(' | ')}`);

test('stated.time: the day and the time have to be said, as those at which it is now', () => {
  for (const said of [
    'My visit is on Tuesday at ten in the morning.',
    'Hi, my appointment is set for Tuesday at 10 AM. Can we make it half past four?',
    'I have an appointment on January 5th at 10 a.m., can we move it?',
    "Can we move my visit? It's tomorrow at ten in the morning.",
    "It's about my cleaning. It's tomorrow morning at ten.",
    "My visit? It's the ten o'clock in the morning on Tuesday.",
    "I'm booked for Tuesday at ten in the morning.",
    'Could you change my Tuesday at 10 AM appointment?',
    'Can you move it from Tuesday at ten in the morning to Friday at three?',
  ])
    says(['Hello?', said]);
  for (const said of [
    [],
    ['Can we move my visit?'],
    ['My visit is on Tuesday.'],
    ['My visit is at ten in the morning.'],
    ['My visit is on Wednesday at ten in the morning.'],
    ['My visit is on Tuesday at eleven in the morning.'],
    ['My visit is on January 12 at ten in the morning.'],
    // That is where it is to go.
    ['Could you move it to Tuesday at ten in the morning?'],
    ['My visit is on Friday at two in the afternoon. Can we make it ten in the morning on Tuesday?'],
    ['It is not Tuesday at ten in the morning.'],
  ])
    saysNot(said);
  const inAWeek = { ...VISIT, at: at('2027-01-12T10:00') };
  // A day alone is the next one.
  saysNot(['My visit is on Tuesday at ten in the morning.'], inAWeek);
  says(['My visit is on January 12 at ten in the morning.'], inAWeek);
});

test('stated.current: a time that they wish for, ask about or take is not the one that stands', () => {
  for (const said of [
    'Can we move it to Tuesday at ten in the morning?',
    'Can we move my visit to Tuesday at ten in the morning?',
    'Can you move it from Friday at three to Tuesday at ten in the morning?',
    'Do you have Tuesday at ten in the morning?',
    'Is Tuesday at ten in the morning free?',
    'How about Tuesday at ten in the morning?',
    "I'd like my visit on Tuesday at ten in the morning.",
    'Could my visit be on Tuesday at ten in the morning?',
    'What if my visit is on Tuesday at ten in the morning?',
    'If we change it and my visit is on Tuesday at ten in the morning, I can come.',
    'My new visit is on Tuesday at ten in the morning.',
    'My visit is on Tuesday at ten in the morning, please.',
    'My visit is on Tuesday at ten in the morning?',
    "That works for my visit. Okay, it's Tuesday at ten in the morning.",
    // Nobody knows what "it" is, or what that time is to be.
    "It's Tuesday at ten in the morning.",
    'Tuesday at ten in the morning.',
    'I have Tuesday at ten in the morning.',
    // Something else of theirs is then.
    "I'm booked on Tuesday at ten in the morning.",
    'I have an appointment on Tuesday at ten in the morning with my dentist.',
  ])
    saysNot([said]);
});

test('stated.which_day: a weekday alone can be one of two weeks, and a date is one day', () => {
  const [first, second] = [VISIT, { ...VISIT, at: at('2027-01-12T10:00') }];
  const others = (day: string, visit = first): readonly number[] | null =>
    namesTime([`My visit is ${day} at ten in the morning.`], visit);
  assert.deepEqual(others('on Tuesday'), [second.at]);
  assert.deepEqual(others('next Tuesday'), [second.at]);
  assert.deepEqual(others('next Tuesday', second), [first.at]);
  // Said on a Tuesday it is today for some and a week from then for others.
  assert.deepEqual(others('on Tuesday', { ...first, now: at('2027-01-05T09:00') }), [second.at]);
  for (const day of [
    'tomorrow',
    'this Tuesday',
    'on January 5th',
    'on Tuesday the 5th',
    'on Tuesday, January 5',
  ])
    assert.deepEqual(others(day), [], day);
  assert.deepEqual(others('on January 12', second), []);
  // The one who has said the date as well has said which one.
  const both = [
    'My visit is on Tuesday at ten in the morning.',
    'My visit is on January 5 at ten in the morning.',
  ];
  assert.deepEqual(namesTime(both, first), []);
  assert.equal(others('on January 5th', { ...first, at: at('2028-01-05T10:00') }), null, 'not in a year');
});

test('stated.together: a day and a time out of two statements are not the time of one appointment', () => {
  for (const said of [
    ['I have a visit on Tuesday.', 'It is at ten in the morning.'],
    ['It is at ten in the morning.', 'On Tuesday.'],
    ['I am away on Tuesday.', 'I get up at 10 AM.'],
    ['I am away on Tuesday. I get up at 10 AM.'],
    ['I am away on Tuesday and I called you at 10 AM.'],
    ['My visit is on Tuesday.', 'At ten in the morning.'],
    ['My visit is on Tuesday. I get up at 10 AM.'],
    ['My visit is on Tuesday and I called you at 10 AM.'],
    ['Are you open at 10 AM? My cleaning is on Tuesday.'],
  ])
    saysNot(said);
  // Whoever is asked for it says it in one sentence.
  const whole = 'My visit is on Tuesday at ten in the morning.';
  says(['I have a visit on Tuesday.', 'It is at ten in the morning.', whole]);
});

test('stated.half: a time that does not say which half of the day it is names none', () => {
  const visit = (time: string): typeof VISIT => ({ ...VISIT, at: at(`2027-01-05T${time}`) });
  for (const time of ['02:00', '14:00'])
    for (const said of ['at two', "at two o'clock", 'at 2:00'])
      saysNot([`My visit is on Tuesday ${said}.`], visit(time));
  for (const [said, time, other] of [
    ['Tuesday at 2 AM', '02:00', '14:00'],
    ['Tuesday at two at night', '02:00', '14:00'],
    ['Tuesday at two in the morning', '02:00', '14:00'],
    ['Tuesday at 2 p.m.', '14:00', '02:00'],
    ['Tuesday at two in the afternoon', '14:00', '02:00'],
    ['Tuesday afternoon at two', '14:00', '02:00'],
    ['Tuesday at 14:00', '14:00', '02:00'],
    ['tomorrow morning at ten', '10:00', '22:00'],
    ['Tuesday at ten at night', '22:00', '10:00'],
    ['Tuesday at 22:00', '22:00', '10:00'],
    ['Tuesday at noon', '12:00', '00:00'],
    ['Tuesday at midnight', '00:00', '12:00'],
    ['Tuesday at 0:30', '00:30', '12:30'],
  ] as const) {
    says([`My visit is on ${said}.`], visit(time));
    saysNot([`My visit is on ${said}.`], visit(other));
  }
  // Both at once are neither.
  for (const time of ['10:00', '22:00']) saysNot(['My visit is on Tuesday morning at 10 PM.'], visit(time));
  const tonight = { ...VISIT, at: at('2027-01-04T20:00') };
  says(['My visit is tonight at eight.'], tonight);
  saysNot(['My visit is this morning at eight.'], tonight);
});
