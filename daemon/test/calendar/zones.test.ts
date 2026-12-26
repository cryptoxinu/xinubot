import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type EventTime,
  checkedTime,
  daysMeet,
  freeIn,
  instantIn,
  instantOf,
  joined,
  utcOf,
  zoneNamed,
} from '../../src/connectors/calendar/time.ts';
import { XinuError } from '../../src/errors.ts';

const at = (iso: string): number => Date.parse(iso);
const timed = (at: string, timeZone: string): EventTime => ({ kind: 'timed', at, timeZone });

test('time.zones: a time that the clocks skip is refused with the next one that there is', () => {
  for (const [local, zone, next] of [
    ['2027-03-28T02:30', 'Europe/Vienna', '2027-03-28T03:00'],
    ['2027-03-14T02:15', 'America/New_York', '2027-03-14T03:00'],
    // Half an hour is all that this island moves its clocks.
    ['2027-10-03T02:10', 'Australia/Lord_Howe', '2027-10-03T02:30'],
  ] as const)
    assert.throws(
      () => checkedTime(timed(local, zone), 'start'),
      (e) =>
        e instanceof XinuError &&
        e.code === 'invalid_argument' &&
        e.details?.['field'] === 'start' &&
        e.details['next'] === next,
      local,
    );
});

test('time.zones: of a time that comes twice the first is taken, and it is said', () => {
  for (const [local, zone, first] of [
    ['2027-10-31T02:30', 'Europe/Vienna', '2027-10-31T00:30Z'],
    ['2027-11-07T01:30', 'America/New_York', '2027-11-07T05:30Z'],
    ['2027-04-04T01:45', 'Australia/Lord_Howe', '2027-04-03T14:45Z'],
  ] as const) {
    const { time, twice } = checkedTime(timed(local, zone), 'start');
    assert.equal(twice, true, local);
    assert.equal(utcOf(time, 'UTC'), at(first), local);
  }
  assert.equal(checkedTime(timed('2027-10-31T03:30', 'Europe/Vienna'), 'start').twice, false);
});

test('time.zones: half hours, the date line and the names of Outlook', () => {
  assert.equal(instantOf('2027-03-04T10:15', 'Asia/Kolkata'), at('2027-03-04T04:45Z'));
  assert.equal(instantOf('2027-03-04T10:15', 'Asia/Kathmandu'), at('2027-03-04T04:30Z'));
  assert.equal(instantOf('2027-03-01T08:00', 'Pacific/Apia'), at('2027-02-28T19:00Z'));
  assert.equal(zoneNamed('W. Europe Standard Time'), 'Europe/Berlin');
  assert.equal(zoneNamed('Europe/Vienna'), 'Europe/Vienna');
  assert.equal(zoneNamed('Customized Time Zone'), null);
  const { time } = checkedTime(timed('2027-07-01T09:00', 'Eastern Standard Time'), 'start');
  assert.deepEqual(time, timed('2027-07-01T09:00', 'America/New_York'));
});

test('time.zones: what is no day, no time or no zone is refused by its field', () => {
  for (const t of [
    timed('2027-02-30T10:00', 'Europe/Vienna'),
    timed('2027-03-04 10:00', 'Europe/Vienna'),
    timed('2027-03-04T25:00', 'Europe/Vienna'),
    timed('2027-03-04T10:00', 'Vienna'),
    { kind: 'all_day', date: '2027-02-29' } as const,
  ])
    assert.throws(() => checkedTime(t, 'end'), /./, JSON.stringify(t));
  assert.equal(instantIn('2027-03-04T10:15:00+01:00', 'from'), at('2027-03-04T09:15Z'));
  // Without an offset it would be another moment for each reader.
  assert.throws(() => instantIn('2027-03-04T10:15:00', 'from'), /offset/);
});

test('time.zones: a whole day is a day wherever it is looked at from', () => {
  // The Thursday of somebody in New York.
  const thursday = { start: at('2027-03-04T05:00Z'), end: at('2027-03-05T05:00Z') };
  assert.equal(daysMeet('2027-03-04', '2027-03-05', thursday, 'America/New_York'), true);
  // The Friday of a calendar in Tokyo begins on their Thursday, and is no Thursday for that.
  assert.equal(daysMeet('2027-03-05', '2027-03-06', thursday, 'America/New_York'), false);
  assert.equal(daysMeet('2027-03-01', '2027-03-04', thursday, 'America/New_York'), false);
});

test('calendar.free_busy: what is busy is joined, and the free time keeps to the hours of the day', () => {
  const hour = (h: number, m = 0): number => Date.UTC(2027, 2, 4, h, m);
  const busy = [
    { start: hour(13), end: hour(14) },
    { start: hour(9, 30), end: hour(10) },
    { start: hour(9, 45), end: hour(11) },
    { start: hour(11), end: hour(11, 40) },
  ];
  assert.deepEqual(joined(busy), [
    { start: hour(9, 30), end: hour(11, 40) },
    { start: hour(13), end: hour(14) },
  ]);
  const hours = { dayStart: '10:00', dayEnd: '18:00', zone: 'Europe/Vienna', minMinutes: 30 };
  // Vienna is an hour ahead of UTC then, so their day is 9 to 17 here.
  assert.deepEqual(freeIn({ start: hour(0), end: hour(24) }, busy, hours), [
    { start: hour(9), end: hour(9, 30) },
    { start: hour(11, 40), end: hour(13) },
    { start: hour(14), end: hour(17) },
  ]);
  assert.deepEqual(freeIn({ start: hour(0), end: hour(24) }, busy, { ...hours, minMinutes: 90 }), [
    { start: hour(14), end: hour(17) },
  ]);
  assert.deepEqual(freeIn({ start: hour(0), end: hour(24) }, [{ start: hour(0), end: hour(24) }], hours), []);
});

test('calendar.free_busy: the hours of the day are those of its clock on both sides of a change', () => {
  const range = { start: at('2027-03-27T00:00Z'), end: at('2027-03-28T22:00Z') };
  const hours = { dayStart: '09:00', dayEnd: '17:00', zone: 'Europe/Vienna', minMinutes: 30 };
  assert.deepEqual(freeIn(range, [], hours), [
    { start: at('2027-03-27T08:00Z'), end: at('2027-03-27T16:00Z') },
    { start: at('2027-03-28T07:00Z'), end: at('2027-03-28T15:00Z') },
  ]);
});
