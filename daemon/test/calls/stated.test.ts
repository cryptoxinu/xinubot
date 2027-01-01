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
  assert.ok(namesTime(said, visit), `it is said: ${said.join(' | ')}`);
const saysNot = (said: readonly string[], visit = VISIT): void =>
  assert.ok(!namesTime(said, visit), `it is not said: ${said.join(' | ')}`);

test('stated.time: the day and the time have to be said, as those at which it is now', () => {
  for (const said of [
    'My visit is on Tuesday at ten in the morning.',
    'I have Tuesday at 10 AM. Can we make it half past four?',
    "It's tomorrow at ten in the morning.",
    "It's tomorrow morning at ten.",
    'It is on January 5th at 10 a.m.',
    "It's the ten o'clock in the morning on Tuesday.",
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

test('stated.together: a day and a time out of two statements are not the time of one appointment', () => {
  for (const said of [
    ['I have a visit on Tuesday.', 'It is at ten in the morning.'],
    ['It is at ten in the morning.', 'On Tuesday.'],
    ['I am away on Tuesday.', 'I get up at 10 AM.'],
    ['I am away on Tuesday. I get up at 10 AM.'],
    ['I am away on Tuesday and I called you at 10 AM.'],
    ['Are you open at 10 AM? My cleaning is on Tuesday.'],
  ])
    saysNot(said);
  // Whoever is asked for it says it in one sentence.
  says(['I have a visit on Tuesday.', 'It is at ten in the morning.', 'Tuesday at ten in the morning.']);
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
