import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOwnWish } from '../../src/scheduler/own-words.ts';
import type { TimeTrigger } from '../../src/scheduler/automation.ts';
import { wallAt } from '../../src/scheduler/cron.ts';
import { nextFiring } from '../../src/scheduler/missed.ts';
import { whenWords } from '../../src/scheduler/words.ts';
import { type WhenAsked, snoozeUntil, whenOf } from '../../src/scheduler/when.ts';
import { DAY, HOUR, MINUTE, NINE } from '../support/scheduler-lab.ts';

const ZONE = 'Europe/Berlin';
const SPARSE = 'FREQ=YEARLY;INTERVAL=10;BYMONTH=1;BYMONTHDAY=20,21;BYHOUR=9';
const when = (asked: WhenAsked) => whenOf(asked, ZONE, NINE);
const cron = (expr: string, tz = 'owner') => ({ kind: 'cron', expr, tz });

/** Every time on the clock at which it comes in this zone, without what has come before. */
function wallsIn(trigger: TimeTrigger, zone: string, after: string): string[] {
  const walls: string[] = [];
  let next = nextFiring(trigger, zone, wallAt(after, zone));
  while (next !== null && walls.length < 9) {
    walls.push(next.key.slice(2));
    next = nextFiring(trigger, zone, next.at);
  }
  return walls;
}

test('when.table: a time once, or a rule, as the app and a bot say it', () => {
  const wall = '2027-01-19T09:00';
  assert.deepEqual(when({ at: wall }), { trigger: { kind: 'once', at: NINE + DAY, wall } });
  assert.deepEqual(when({ at: '2027-01-19 09:00' }).trigger, { kind: 'once', at: NINE + DAY, wall });
  assert.deepEqual(when({ at: '2027-01-18T10:00Z' }).trigger, { kind: 'once', at: NINE + 2 * HOUR });
  assert.deepEqual(when({ at: '20m' }).trigger, { kind: 'once', at: NINE + 20 * MINUTE });
  // A place that was named keeps the time there.
  assert.deepEqual(when({ at: wall, tz: 'Asia/Tokyo' }).trigger, {
    ...{ kind: 'once', at: NINE + 16 * HOUR },
  });
  const rules: [WhenAsked, string][] = [
    [{ every: 'day', at: '09:30' }, '30 9 * * *'],
    [{ every: 'weekday', at: '07:00' }, '0 7 * * 1-5'],
    [{ every: 'week', at: '2027-01-24T18:00' }, '0 18 * * 0'],
    [{ every: 'month', at: '2027-01-31T08:00' }, '0 8 31L * *'],
    [{ every: '0 9 * * 1' }, '0 9 * * 1'],
    [{ every: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH;BYHOUR=8;BYMINUTE=15' }, '15 8 * * 1,4'],
    [{ every: 'FREQ=MONTHLY;BYMONTHDAY=-1', at: '12:00' }, '0 12 L * *'],
  ];
  for (const [asked, expr] of rules) assert.deepEqual(when(asked).trigger, cron(expr), expr);
  assert.deepEqual(
    when({ every: 'day', at: '09:30', tz: 'Asia/Tokyo' }).trigger,
    cron('30 9 * * *', 'Asia/Tokyo'),
  );
  // Until counts the whole of its last day.
  assert.equal(
    when({ every: 'day', at: '09:00', until: '2027-01-20' }).expiresAt,
    NINE + 2 * DAY + 15 * HOUR,
  );
});

test('when.rules: each second or third time, counted weekdays and days left out, with their days and their words', () => {
  const days = (every: string, n: number, except?: string[]): string[] => {
    const { trigger, expiresAt } = when({ every, at: '09:00', ...(except === undefined ? {} : { except }) });
    const found: string[] = [];
    let after = NINE;
    for (let i = 0; i < n; i++) {
      const next = nextFiring(trigger, ZONE, after);
      if (next === null || next.at >= (expiresAt ?? Infinity)) break;
      found.push(
        Temporal.Instant.fromEpochMilliseconds(next.at).toZonedDateTimeISO(ZONE).toString().slice(0, 16),
      );
      after = next.at;
    }
    return [whenWords(trigger, ZONE), ...found.map((x) => x.replace('T09:00', ''))];
  };
  const here = ', where you are';
  const rules: [string, string, ...string[]][] = [
    [
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU',
      'every 2 weeks on Tuesday at 09:00',
      '2027-01-19',
      '2027-02-02',
      '2027-02-16',
    ],
    ['FREQ=MONTHLY;BYDAY=2TU', 'every month on the second Tuesday at 09:00', '2027-02-09', '2027-03-09'],
    [
      'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1',
      'every month on the last Friday at 09:00',
      '2027-01-29',
      '2027-02-26',
      '2027-03-26',
    ],
    [
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'every month on the last weekday at 09:00',
      '2027-01-29',
      '2027-02-26',
      '2027-03-31',
    ],
    ['FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=5', 'every year on 5 March at 09:00', '2027-03-05', '2028-03-05'],
    [
      'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=31',
      'every 3 months on the 31st at 09:00',
      '2027-01-31',
      '2027-04-30',
      '2027-07-31',
    ],
    ['FREQ=DAILY;INTERVAL=3', 'every 3 days at 09:00', '2027-01-19', '2027-01-22', '2027-01-25'],
    // Calendars write the first day of their week into each rule.
    [
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;WKST=SU',
      'every 2 weeks on Monday and Wednesday at 09:00',
      ...['2027-01-20', '2027-02-01', '2027-02-03', '2027-02-15'],
    ],
    ['FREQ=WEEKLY;BYDAY=SU,MO;WKST=SU', 'every Monday and Sunday at 09:00', '2027-01-24', '2027-01-25'],
    [
      'FREQ=MONTHLY;BYMONTHDAY=-2',
      'every month on the second last day at 09:00',
      ...['2027-01-30', '2027-02-27', '2027-03-30'],
    ],
  ];
  for (const [rule, words, ...expected] of rules)
    assert.deepEqual(days(rule, expected.length), [words + here, ...expected], rule);
  // A day that is left out moves none of the others.
  const [, ...left] = days('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', 2, ['2027-02-02']);
  assert.deepEqual(left, ['2027-01-19', '2027-02-16']);
  const [, ...week] = days('FREQ=WEEKLY;BYDAY=MO', 3, ['2027-01-25/2027-02-07']);
  assert.deepEqual(week, ['2027-02-08', '2027-02-15', '2027-02-22']);
  const [, ...ends] = days('FREQ=DAILY;UNTIL=20270120T235959', 9);
  assert.deepEqual(ends, ['2027-01-19', '2027-01-20']);
  // So often in all. One that is left out was one of them.
  const [, ...three] = days('FREQ=DAILY;COUNT=3', 9);
  assert.deepEqual(three, ['2027-01-19', '2027-01-20', '2027-01-21']);
  const [, ...two] = days('FREQ=DAILY;COUNT=3', 9, ['2027-01-20']);
  assert.deepEqual(two, ['2027-01-19', '2027-01-21']);
  const [, ...others] = days('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;COUNT=2', 9);
  assert.deepEqual(others, ['2027-01-19', '2027-02-02']);
});

test('when.count: it ends with its last day on the clock, or with the last time where that day has more, and never after the end that was named', () => {
  const ends = (asked: WhenAsked): [string | undefined, number | undefined] => {
    const { trigger, expiresAt } = when(asked);
    return [trigger.kind === 'cron' ? trigger.last : undefined, expiresAt];
  };
  const midnight = NINE + 15 * HOUR;
  assert.deepEqual(ends({ every: 'FREQ=DAILY;COUNT=2', at: '09:00' }), ['2027-01-20', undefined]);
  // The first day that is given is the first of them.
  assert.deepEqual(ends({ every: 'FREQ=DAILY;COUNT=2', at: '2027-01-25T09:00' }), ['2027-01-26', undefined]);
  // At noon today and at eight tomorrow: the third would be at noon.
  const twice = { every: 'FREQ=DAILY;BYHOUR=8,12;COUNT=2' };
  assert.deepEqual(ends(twice), ['2027-01-19T08:00', undefined]);
  const both = { every: 'FREQ=DAILY;COUNT=9', at: '09:00' };
  assert.deepEqual(ends({ ...both, until: '2027-01-20' }), ['2027-01-27', midnight + 2 * DAY]);
  assert.deepEqual(ends({ ...both, until: '2027-03-01' }), ['2027-01-27', midnight + 42 * DAY]);
  // Nine years apart are still found one after the other.
  const sparse = { every: 'FREQ=YEARLY;INTERVAL=9;COUNT=2', at: '2027-03-05T09:00' };
  assert.deepEqual(ends(sparse), ['2036-03-05', undefined]);
  // The owner reads where it ends.
  assert.match(whenWords(when(both).trigger, ZONE), /, until 27 January 2027$/);
  assert.match(whenWords(when(twice).trigger, ZONE), /, until 19 January 2027 at 08:00$/);
});

test('when.count: whoever has gone west or east since has the same times on the clock, and none after the last', () => {
  const { trigger } = whenOf({ every: 'FREQ=DAILY;COUNT=2', at: '23:00' }, 'America/New_York', NINE);
  for (const zone of ['America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'])
    assert.deepEqual(
      wallsIn(trigger, zone, '2027-01-18T12:00'),
      ['2027-01-18T23:00', '2027-01-19T23:00'],
      zone,
    );
  // Made when the time of that day was over. In the west it is still ahead, and is none of the two.
  const late = whenOf({ every: 'FREQ=DAILY;COUNT=2', at: '23:00' }, 'America/New_York', NINE + 21 * HOUR);
  const west = wallsIn(late.trigger, 'America/Los_Angeles', '2027-01-18T21:00');
  assert.deepEqual(west, ['2027-01-19T23:00', '2027-01-20T23:00']);
});

test('when.count: two times that the change to summer time makes one are two of the count, wherever the owner is by then', () => {
  const zones = ['America/New_York', 'America/Phoenix', 'America/Los_Angeles', 'Europe/Berlin'];
  const [two, three, next] = ['2027-03-14T02:00', '2027-03-14T03:00', '2027-03-15T02:00'];
  const counted: [number, string[]][] = [
    [1, [two]],
    [2, [two, three]],
    [3, [two, three, next]],
  ];
  for (const made of zones)
    for (const [n, walls] of counted) {
      const now = wallAt('2027-03-13T12:00', made);
      const { trigger } = whenOf({ every: `FREQ=DAILY;BYHOUR=2,3;COUNT=${n}` }, made, now);
      for (const zone of zones) {
        // The clocks go from two to three in both of these on that day.
        const isOne = zone === 'America/New_York' || zone === 'America/Los_Angeles';
        const expected = walls.filter((wall) => !isOne || wall !== three);
        assert.deepEqual(wallsIn(trigger, zone, '2027-03-13T12:00'), expected, `${n} of ${made} in ${zone}`);
      }
    }
});

test('when.refused: what it may not mean is said with its field', () => {
  const refused: [WhenAsked, string, RegExp][] = [
    [{}, 'invalid_argument', /say when/],
    [{ at: '2027-01-18T08:00' }, 'invalid_argument', /is over/],
    [{ at: '09:00' }, 'invalid_argument', /the day and the time/],
    [{ at: 'soon' }, 'invalid_argument', /no date and time/],
    [{ at: '2027-01-19T09:00', until: '2027-02-01' }, 'invalid_argument', /repeats/],
    [{ every: 'week', at: '09:00' }, 'invalid_argument', /the first day too/],
    [{ every: 'day' }, 'invalid_argument', /what time/],
    [{ every: 'FREQ=MONTHLY;BYDAY=1MO,2TU', at: '09:00' }, 'unsupported', /each counted by itself/],
    [{ every: 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13', at: '09:00' }, 'unsupported', /certain day/],
    [{ every: 'FREQ=DAILY;COUNT=367', at: '09:00' }, 'unsupported', /COUNT/],
    // The clock looks nine years ahead. The second of these would never come.
    [{ every: 'FREQ=YEARLY;INTERVAL=10;COUNT=2', at: '2027-03-05T09:00' }, 'unsupported', /years between/],
    [{ every: 'FREQ=YEARLY;INTERVAL=10', at: '2027-03-05T09:00' }, 'unsupported', /years between/],
    // Two days of one January, and then none for ten years, also where it would have ended before.
    [{ every: SPARSE }, 'unsupported', /years between/],
    [{ every: `${SPARSE};COUNT=2` }, 'unsupported', /years between/],
    [{ every: `${SPARSE};UNTIL=20270301` }, 'unsupported', /years between/],
    // Every 99 months, which is a January again after 33 years.
    [{ every: SPARSE.replace('YEARLY;INTERVAL=10', 'MONTHLY;INTERVAL=99') }, 'unsupported', /years between/],
    // A February has five Mondays every 28 years.
    [{ every: 'FREQ=YEARLY;BYMONTH=2;BYDAY=5MO', at: '09:00' }, 'unsupported', /years between/],
    [{ every: 'FREQ=DAILY;COUNT=0', at: '09:00' }, 'invalid_argument', /no number of times/],
    [{ every: 'FREQ=DAILY;COUNT=3;UNTIL=20270201', at: '09:00' }, 'invalid_argument', /not both/],
    [{ every: 'FREQ=YEARLY;BYWEEKNO=3', at: '09:00' }, 'unsupported', /BYWEEKNO/],
    [{ every: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU', at: '09:00' }, 'unsupported', /both sides/],
    [{ every: 'FREQ=DAILY;WKST=XX', at: '09:00' }, 'invalid_argument', /no day such as MO/],
    [{ every: 'FREQ=MONTHLY;BYMONTHDAY=-2,31', at: '09:00' }, 'unsupported', /BYMONTHDAY/],
    [{ every: 'day', at: '09:00', except: ['Friday'] }, 'invalid_argument', /no day such as/],
    [{ at: '2027-01-19T09:00', except: ['2027-01-19'] }, 'invalid_argument', /leaves days out/],
    [{ at: '2027-01-19T09:00', tz: 'Mars/Base' }, 'invalid_argument', /no time zone/],
  ];
  for (const [asked, code, message] of refused)
    assert.throws(() => when(asked), { code, message }, JSON.stringify(asked));
  for (const every of [SPARSE, `${SPARSE};COUNT=2`])
    assert.throws(() => when({ every }), { details: { reason: 'not_built' } }, every);
});

test('when.sparse: whatever the clock finds again is taken, and comes again', () => {
  const daysOf = (every: string): string[] => {
    const { trigger } = when({ every });
    const found: string[] = [];
    for (let next = nextFiring(trigger, ZONE, NINE); next !== null && found.length < 4;)
      next = (found.push(next.key.slice(2, 12)), nextFiring(trigger, ZONE, next.at, next.key));
    return found;
  };
  assert.deepEqual(daysOf(SPARSE.replace('INTERVAL=10', 'INTERVAL=9')), [
    ...['2027-01-20', '2027-01-21', '2036-01-20', '2036-01-21'],
  ]);
  // The last of February, where a year has no 29th.
  const leap = (n: number): string => `FREQ=YEARLY;INTERVAL=${n};BYMONTH=2;BYMONTHDAY=29;BYHOUR=9`;
  assert.deepEqual(daysOf(leap(4)), ['2027-02-28', '2031-02-28', '2035-02-28', '2039-02-28']);
  assert.deepEqual(daysOf(leap(8)), ['2027-02-28', '2035-02-28', '2043-02-28', '2051-02-28']);
  assert.throws(() => when({ every: leap(10) }), { code: 'unsupported' });
  // The 29th alone, as a cron expression says it.
  assert.deepEqual(daysOf('0 9 29 2 *'), ['2028-02-29', '2032-02-29', '2036-02-29', '2040-02-29']);
});

test('when.snooze', () => {
  assert.equal(snoozeUntil('10m', ZONE, NINE), NINE + 10 * MINUTE);
  assert.equal(snoozeUntil('1h', ZONE, NINE), NINE + HOUR);
  assert.equal(snoozeUntil('tomorrow', ZONE, NINE + 9 * HOUR), NINE + DAY);
  assert.equal(snoozeUntil('2027-01-18T20:00', ZONE, NINE), NINE + 11 * HOUR);
  assert.throws(() => snoozeUntil('2027-01-18T08:00', ZONE, NINE), { code: 'invalid_argument' });
});

test('remind.words: every second one, a counted weekday and an end are the owner’s only when they said so', () => {
  const own = (said: string, every: string): boolean =>
    isOwnWish(
      [{ text: said, at: NINE, deviceId: 'dev_a' }],
      'water the plants',
      when({ every, at: '09:00' }),
      ZONE,
    );
  const second = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU';
  assert.equal(own('every other Tuesday at 9 water the plants', second), true);
  assert.equal(own('every 2 weeks on Tuesday at 9 water the plants', second), true);
  assert.equal(own('every other Tuesday at 9 water the plants', 'FREQ=WEEKLY;BYDAY=TU'), false);
  assert.equal(own('every Tuesday at 9 water the plants', second), false);
  const first = 'FREQ=MONTHLY;BYDAY=1MO';
  assert.equal(own('every first Monday of the month at 9 water the plants', first), true);
  assert.equal(own('every Monday at 9 water the plants', first), false);
  assert.equal(own('every first Monday of the month at 9 water the plants', 'FREQ=WEEKLY;BYDAY=MO'), false);
});

test('remind.words: the text and the time stand in what the owner wrote, or it is the bot’s wish', () => {
  // Written on a Monday at nine.
  const own = (said: string, text: string, asked: WhenAsked): boolean =>
    isOwnWish([{ text: said, at: NINE, deviceId: 'dev_a' }], text, when(asked), ZONE);
  const theirs: [string, string, WhenAsked][] = [
    ['Remind me to call my mom tomorrow at 9', 'Call your mom', { at: '2027-01-19T09:00' }],
    ['remind me at 5pm to buy milk', 'Buy milk', { at: '2027-01-18T17:00' }],
    ['remind me in 20 minutes to take the bread out', 'take the bread out', { at: '20m' }],
    ['On January 25th at 18:30: pay the rent.', 'Pay the rent', { at: '2027-01-25T18:30' }],
    ['every weekday at 7 in the morning, stretch', 'stretch', { every: 'weekday', at: '07:00' }],
    ['Every Monday and Thursday at 8:15 water the plants', 'water the plants', { every: '15 8 * * 1,4' }],
    [
      'every month on the 31st at noon pay the rent',
      'pay the rent',
      { every: 'month', at: '2027-01-31T12:00' },
    ],
    ['call Kei tomorrow at 9 Tokyo time', 'call Kei', { at: '2027-01-19T09:00', tz: 'Asia/Tokyo' }],
  ];
  for (const [said, text, asked] of theirs) assert.equal(own(said, text, asked), true, said);
  const bots: [string, string, WhenAsked][] = [
    ['Remind me to call my mom tomorrow at 9', 'Phone your mother', { at: '2027-01-19T09:00' }],
    ['Remind me to call my mom tomorrow at 9', 'Call your mom', { at: '2027-01-19T10:00' }],
    ['Remind me to call my mom tomorrow at 9', 'Call your mom', { at: '2027-01-20T09:00' }],
    ['Remind me to call my mom tomorrow', 'Call your mom', { at: '2027-01-19T09:00' }],
    ['remind me at 5pm to buy milk', 'buy milk', { at: '2027-01-19T05:00' }],
    ['buy 9 eggs tomorrow', 'buy 9 eggs', { at: '2027-01-19T09:00' }],
    ['every day at 7 stretch', 'stretch', { at: '2027-01-19T07:00' }],
    ['tomorrow at 7 stretch', 'stretch', { every: 'day', at: '07:00' }],
    ['every Monday at 8 water the plants', 'water the plants', { every: 'day', at: '08:00' }],
    ['call Kei tomorrow at 9', 'call Kei', { at: '2027-01-19T09:00', tz: 'Asia/Tokyo' }],
    ['every day at 7 stretch', 'stretch', { every: 'day', at: '07:00', until: '2027-02-01' }],
  ];
  for (const [said, text, asked] of bots) assert.equal(own(said, text, asked), false, `${said} / ${text}`);
});
