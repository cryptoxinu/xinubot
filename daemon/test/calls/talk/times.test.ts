import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWithin, spansIn, timesIn } from '../../../src/calls/talk/times.ts';

const read = (text: string): string[] =>
  timesIn(text).map(
    (t) => `${String(Math.floor(t.at / 60))}:${String(t.at % 60).padStart(2, '0')}${t.half ?? ''}`,
  );

test('times.read: times as people say them, and counts that are none', () => {
  const CASES: [string, string[]][] = [
    ['at seven', ['7:00']],
    ['7:30 pm', ['7:30pm']],
    ['half past six in the evening', ['6:30pm']],
    ['quarter to eight', ['7:45']],
    ['at noon', ['0:00pm']],
    ["seven o'clock", ['7:00']],
    ['seven thirty', ['7:30']],
    ['between 6 and 8', ['6:00', '8:00']],
    ['We only have nine.', ['9:00']],
    ['Nine works.', ['9:00']],
    ['Sorry, nine or ten.', ['9:00', '10:00']],
    ['We have one.', []],
    ['a table for seven', []],
    ['So a table for two at seven?', ['7:00']],
    ['two people', []],
    ['at 7 people we stop', []],
    ['our number is 555-0142', []],
    ['it is $7', []],
  ];
  for (const [text, want] of CASES) assert.deepEqual(read(text), want, text);
});

test('times.within: a time counts only inside what was signed', () => {
  const inside = (time: string, signed: string): boolean => {
    const [t] = timesIn(time);
    assert.ok(t !== undefined, time);
    return isWithin(t, spansIn(signed));
  };
  assert.ok(inside('at seven', 'Any time from six to eight.'));
  assert.ok(inside('at 6:30 pm', 'Any time from six to eight.'));
  assert.ok(inside('at eight', 'between 6 and 8 pm'));
  assert.ok(!inside('at 8:15', 'between 6 and 8 pm'));
  assert.ok(!inside('at 7 am', 'from 6 pm to 8 pm'));
  assert.ok(!inside('at nine', 'at seven'));
  assert.ok(inside('at 1 pm', 'from 11 am to 2 pm'));
  assert.ok(!inside('at 3 pm', 'from 11 am to 2 pm'));
});
