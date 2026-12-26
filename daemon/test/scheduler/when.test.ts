import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOwnWish } from '../../src/scheduler/own-words.ts';
import { type WhenAsked, snoozeUntil, whenOf } from '../../src/scheduler/when.ts';
import { DAY, HOUR, MINUTE, NINE } from '../support/scheduler-lab.ts';

const ZONE = 'Europe/Berlin';
const when = (asked: WhenAsked) => whenOf(asked, ZONE, NINE);
const cron = (expr: string, tz = 'owner') => ({ kind: 'cron', expr, tz });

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

test('when.refused: what it may not mean is said with its field', () => {
  const refused: [WhenAsked, string, RegExp][] = [
    [{}, 'invalid_argument', /say when/],
    [{ at: '2027-01-18T08:00' }, 'invalid_argument', /is over/],
    [{ at: '09:00' }, 'invalid_argument', /the day and the time/],
    [{ at: 'soon' }, 'invalid_argument', /no date and time/],
    [{ at: '2027-01-19T09:00', until: '2027-02-01' }, 'invalid_argument', /repeats/],
    [{ every: 'week', at: '09:00' }, 'invalid_argument', /the first day too/],
    [{ every: 'day' }, 'invalid_argument', /what time/],
    [{ every: 'FREQ=DAILY;INTERVAL=2', at: '09:00' }, 'unsupported', /second or third/],
    [{ every: 'FREQ=MONTHLY;BYDAY=1MO', at: '09:00' }, 'unsupported', /BYDAY/],
    [{ at: '2027-01-19T09:00', tz: 'Mars/Base' }, 'invalid_argument', /no time zone/],
  ];
  for (const [asked, code, message] of refused)
    assert.throws(() => when(asked), { code, message }, JSON.stringify(asked));
});

test('when.snooze', () => {
  assert.equal(snoozeUntil('10m', ZONE, NINE), NINE + 10 * MINUTE);
  assert.equal(snoozeUntil('1h', ZONE, NINE), NINE + HOUR);
  assert.equal(snoozeUntil('tomorrow', ZONE, NINE + 9 * HOUR), NINE + DAY);
  assert.equal(snoozeUntil('2027-01-18T20:00', ZONE, NINE), NINE + 11 * HOUR);
  assert.throws(() => snoozeUntil('2027-01-18T08:00', ZONE, NINE), { code: 'invalid_argument' });
});

test('remind.words: the text and the time stand in what the owner wrote, or it is the bot’s wish', () => {
  // Written on a Monday at nine.
  const own = (said: string, text: string, asked: WhenAsked): boolean =>
    isOwnWish([{ text: said, at: NINE }], text, when(asked), ZONE);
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
