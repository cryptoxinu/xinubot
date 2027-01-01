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

test('stated.time: the day and the time have to be said, as those at which it is now', () => {
  for (const said of [
    ['My visit is on Tuesday at ten.'],
    ['I have Tuesday at 10 AM. Can we make it half past four?'],
    ["It's tomorrow at ten."],
    ['It is on January 5th at ten.'],
    ['I have a visit on Tuesday.', 'It is at ten.'],
    ['It is at ten.', 'On Tuesday.'],
  ])
    assert.ok(namesTime(said, VISIT), said.join(' | '));
  for (const said of [
    [],
    ['Can we move my visit?'],
    ['My visit is on Tuesday.'],
    ['My visit is at ten.'],
    ['My visit is on Wednesday at ten.'],
    ['My visit is on Tuesday at eleven.'],
    ['My visit is on Tuesday at 10 PM.'],
    ['My visit is on January 12 at ten.'],
    // That is where it is to go.
    ['Could you move it to Tuesday at ten?'],
    ['My visit is on Friday at two. Can we make it ten on Tuesday?'],
    ['It is not Tuesday at ten.'],
  ])
    assert.ok(!namesTime(said, VISIT), said.join(' | '));
  const inAWeek = { ...VISIT, at: at('2027-01-12T10:00') };
  assert.ok(!namesTime(['My visit is on Tuesday at ten.'], inAWeek), 'a day alone is the next one');
  assert.ok(namesTime(['My visit is on January 12 at ten.'], inAWeek));
});
