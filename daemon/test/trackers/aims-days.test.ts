import assert from 'node:assert/strict';
import { test } from 'node:test';
import { periodOf, spanOn, timeOf, timeWords } from '../../src/trackers/aims/days.ts';
import type { What } from '../../src/trackers/aims/types.ts';
import { codeIs } from '../support/temp-store.ts';

/** The days of an aim are found by code, and what the words name themselves has to agree (R-653). */

// A Sunday.
const TODAY = '2027-01-10';

test('aims.days: each form gives its last day, and a month that has gone by is the one of next year', () => {
  const table: [string, string, string, string?][] = [
    ['this_year', 'this year', '2027-12-31', '2027-01-01'],
    ['this_week', 'this week', '2027-01-10', '2027-01-04'],
    ['this_quarter', 'in this quarter', '2027-03-31', '2027-01-01'],
    ['next_month', 'next month', '2027-02-28', '2027-02-01'],
    ['month:6', 'by June', '2027-06-30'],
    ['month:6', 'bis Juni', '2027-06-30'],
    ['month:1', 'in January', '2027-01-31'],
    ['weekday:5', 'by Friday', '2027-01-15'],
    ['weekday:7', 'by Sunday', '2027-01-17'],
    ['in:3 months', 'in three months', '2027-04-10'],
    ['in:1 month', 'in a month', '2027-02-10'],
    ['2027-06-30', 'by 30 June', '2027-06-30'],
  ];
  for (const [until, words, last, since = TODAY] of table) {
    const got = timeOf(until, words, TODAY);
    assert.deepEqual([got.until, got.since], [last, since], `${until}: ${words}`);
    assert.equal(
      got.from,
      since > TODAY ? since : TODAY,
      'nobody is behind for the time before they said it',
    );
  }
});

test('aims.days: a day that the words do not name, one that is over and one too far away are refused', () => {
  const wrong: [string, string][] = [
    ['month:6', 'by July'],
    ['weekday:5', 'by Monday'],
    ['in:3 months', 'in four months'],
    ['2027-06-30', 'by 30 July'],
    ['2026-06-30', 'by 30 June 2026'],
    ['in:20 years', 'in 20 years'],
    ['soon', 'soon'],
  ];
  for (const [until, words] of wrong)
    assert.throws(() => timeOf(until, words, TODAY), codeIs('invalid_argument'), `${until}: ${words}`);
});

test('aims.days: one that begins anew counts from the first day of its week, from nothing', () => {
  const what: What = {
    ...{ counts: 'entries', where: [], goal: { n: 3 }, start: 1, every: 'week' },
    ...{ since: '2027-01-04', from: '2027-01-06' },
  };
  assert.deepEqual(spanOn(what, '2027-01-08'), {
    ...{ since: '2027-01-04', from: '2027-01-06', start: 1, until: '2027-01-10' },
  });
  assert.deepEqual(spanOn(what, '2027-01-13'), {
    ...{ since: '2027-01-11', from: '2027-01-11', start: 0, until: '2027-01-17' },
  });
  assert.equal(timeWords(what, '2027-01-13'), 'every week');
  assert.deepEqual(periodOf('quarter', '2027-05-31'), { from: '2027-04-01', to: '2027-06-30' });
});

for (const [until, words] of [
  ['in:1 month', 'this year'],
  ['in:2 weeks', 'in twenty two weeks'],
  ['in:3 months', 'in three weeks'],
  ['next_month', 'this month'],
] as const) {
  test(`aims.days: ${words} does not mean ${until}`, () => {
    assert.throws(() => timeOf(until, words, TODAY), codeIs('invalid_argument'));
  });
}
