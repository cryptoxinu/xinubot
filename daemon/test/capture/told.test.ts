import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAhead, namesFigure } from '../../src/capture/told.ts';

test('capture.told: a time of day, a date and what is to come are no figure of what happened', () => {
  for (const said of [
    'Dentist at 9',
    'The call was at nine',
    'Tom called at 9:30',
    'I woke up at 7 am',
    'We met on 14 March 2026',
    'It arrived on March 3rd',
    'Die Sitzung war um 14 Uhr',
    'Um neun war er da',
    'That was the last one',
    'No one was there',
    'He left before 10.',
  ])
    assert.equal(namesFigure(said), false, said);
  for (const said of [
    'Ran 5k',
    'Coffee 4.20',
    'Coffee at 4.20',
    '82.4 kg',
    'Weight at 82 kg this morning',
    'Gave up at 10 km',
    'two glasses of water',
    'I had one coffee',
    'Slept 7 hours, woke up at 6',
    'Spent 30 at 9:15',
    'Headache 6 of 10 since 14:00',
    'fünf Kilometer gelaufen',
    'Read 40 pages before 10',
  ])
    assert.equal(namesFigure(said), true, said);
  for (const said of [
    'Tomorrow at 9 I run 5 km',
    "I'll pay 20 later",
    'I am going to swim 30 laps',
    'We meet next Friday at 9 with 4 people',
    'I have to buy 3 lamps',
    'Morgen um 9 zum Arzt',
  ])
    assert.equal(isAhead(said), true, said);
  for (const said of ['Ran 5k this morning', 'I went to bed at 11', 'Heute Morgen 5 km', 'Willow tree 3 m'])
    assert.equal(isAhead(said), false, said);
});
