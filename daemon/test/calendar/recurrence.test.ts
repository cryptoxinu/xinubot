import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NotSaid,
  type Rule,
  TooMuch,
  graphRule,
  instancesOf,
  keyOf,
  movedRule,
  newBudget,
  parseRule,
  ruleOfGraph,
  ruleText,
} from '../../src/connectors/calendar/recurrence.ts';
import { lasting } from '../../src/connectors/calendar/clock.ts';
import type { EventTime } from '../../src/connectors/calendar/time.ts';
import { instantOf } from '../../src/connectors/calendar/time.ts';

const timed = (at: string, timeZone: string): EventTime => ({ kind: 'timed', at, timeZone });
const day = (date: string): EventTime => ({ kind: 'all_day', date });

interface Fixture {
  says: string;
  start: EventTime;
  end?: EventTime;
  rule: string;
  from: string;
  to: string;
  except?: EventTime[];
  also?: EventTime[];
  /** Instants in UTC, or days. */
  gives: string[];
}
const VIENNA = 'Europe/Vienna';
const FIXTURES: Fixture[] = [
  {
    ...{ says: 'weekly over the start of summer time', start: timed('2027-03-22T09:00', VIENNA) },
    ...{ rule: 'FREQ=WEEKLY', from: '2027-03-20T00:00Z', to: '2027-04-06T00:00Z' },
    gives: ['2027-03-22T08:00Z', '2027-03-29T07:00Z', '2027-04-05T07:00Z'],
  },
  {
    ...{ says: 'weekly over the end of it, elsewhere', start: timed('2027-11-01T09:00', 'America/New_York') },
    ...{ rule: 'FREQ=WEEKLY;BYDAY=MO', from: '2027-11-01T00:00Z', to: '2027-11-09T00:00Z' },
    gives: ['2027-11-01T13:00Z', '2027-11-08T14:00Z'],
  },
  {
    ...{ says: 'clocks that move by half an hour', start: timed('2027-10-02T09:00', 'Australia/Lord_Howe') },
    ...{ rule: 'FREQ=DAILY', from: '2027-10-01T12:00Z', to: '2027-10-03T12:00Z' },
    gives: ['2027-10-01T22:30Z', '2027-10-02T22:00Z'],
  },
  {
    ...{ says: 'a time that is skipped once', start: timed('2027-03-27T02:30', VIENNA) },
    ...{ rule: 'FREQ=DAILY', from: '2027-03-27T00:00Z', to: '2027-03-30T00:00Z' },
    gives: ['2027-03-27T01:30Z', '2027-03-28T01:30Z', '2027-03-29T00:30Z'],
  },
  {
    ...{ says: 'a time that comes twice once', start: timed('2027-10-30T02:30', VIENNA) },
    ...{ rule: 'FREQ=DAILY', from: '2027-10-30T00:00Z', to: '2027-11-02T00:00Z' },
    gives: ['2027-10-30T00:30Z', '2027-10-31T00:30Z', '2027-11-01T01:30Z'],
  },
  {
    ...{ says: 'behind the date line', start: timed('2027-03-01T08:00', 'Pacific/Apia') },
    ...{ rule: 'FREQ=WEEKLY;BYDAY=MO', from: '2027-02-28T00:00Z', to: '2027-03-08T00:00Z' },
    gives: ['2027-02-28T19:00Z', '2027-03-07T19:00Z'],
  },
  {
    ...{ says: 'a zone of half an hour', start: timed('2027-03-04T10:15', 'Asia/Kolkata') },
    ...{ rule: 'FREQ=DAILY;COUNT=2', from: '2027-03-01T00:00Z', to: '2027-04-01T00:00Z' },
    gives: ['2027-03-04T04:45Z', '2027-03-05T04:45Z'],
  },
  {
    ...{ says: 'whole days over a change', start: day('2027-03-21'), end: day('2027-03-22') },
    ...{ rule: 'FREQ=WEEKLY', from: '2027-03-20T00:00Z', to: '2027-04-05T00:00Z' },
    gives: ['2027-03-21', '2027-03-28', '2027-04-04'],
  },
  {
    ...{ says: 'the 31st of the months that have one', start: timed('2027-01-31T12:00', 'UTC') },
    ...{ rule: 'FREQ=MONTHLY', from: '2027-01-01T00:00Z', to: '2027-06-01T00:00Z' },
    gives: ['2027-01-31T12:00Z', '2027-03-31T12:00Z', '2027-05-31T12:00Z'],
  },
  {
    ...{ says: 'the last Friday', start: day('2027-01-29'), end: day('2027-01-30') },
    ...{ rule: 'FREQ=MONTHLY;BYDAY=-1FR', from: '2027-01-01T00:00Z', to: '2027-04-01T00:00Z' },
    gives: ['2027-01-29', '2027-02-26', '2027-03-26'],
  },
  {
    ...{ says: 'the second Tuesday', start: day('2027-02-09'), end: day('2027-02-10') },
    ...{ rule: 'FREQ=MONTHLY;BYDAY=2TU', from: '2027-02-01T00:00Z', to: '2027-05-01T00:00Z' },
    gives: ['2027-02-09', '2027-03-09', '2027-04-13'],
  },
  {
    ...{ says: 'the first working day', start: day('2027-04-01'), end: day('2027-04-02') },
    rule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1',
    ...{ from: '2027-04-01T00:00Z', to: '2027-07-01T00:00Z' },
    gives: ['2027-04-01', '2027-05-03', '2027-06-01'],
  },
  {
    ...{ says: 'February 29', start: day('2024-02-29'), end: day('2024-03-01') },
    ...{ rule: 'FREQ=YEARLY', from: '2024-01-01T00:00Z', to: '2029-01-01T00:00Z' },
    gives: ['2024-02-29', '2028-02-29'],
  },
  {
    ...{ says: 'three times', start: timed('2027-05-01T08:00', 'UTC') },
    ...{ rule: 'FREQ=DAILY;COUNT=3', from: '2027-05-01T00:00Z', to: '2027-06-01T00:00Z' },
    gives: ['2027-05-01T08:00Z', '2027-05-02T08:00Z', '2027-05-03T08:00Z'],
  },
  {
    ...{ says: 'until an instant, which counts', start: timed('2027-05-01T10:00', VIENNA) },
    ...{ rule: 'FREQ=DAILY;UNTIL=20270503T080000Z', from: '2027-05-01T00:00Z', to: '2027-06-01T00:00Z' },
    gives: ['2027-05-01T08:00Z', '2027-05-02T08:00Z', '2027-05-03T08:00Z'],
  },
  {
    ...{ says: 'until a day, which counts', start: day('2027-05-01'), end: day('2027-05-02') },
    ...{ rule: 'FREQ=DAILY;UNTIL=20270503', from: '2027-05-01T00:00Z', to: '2027-06-01T00:00Z' },
    gives: ['2027-05-01', '2027-05-02', '2027-05-03'],
  },
  {
    ...{ says: 'two days of every second week', start: day('2027-03-01'), end: day('2027-03-02') },
    ...{ rule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', from: '2027-03-01T00:00Z', to: '2027-03-20T00:00Z' },
    gives: ['2027-03-01', '2027-03-03', '2027-03-15', '2027-03-17'],
  },
  {
    // Both of these stand in RFC 5545.
    ...{ says: 'a week that begins on Monday', start: day('1997-08-05'), end: day('1997-08-06') },
    rule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO',
    ...{ from: '1997-08-01T00:00Z', to: '1997-10-01T00:00Z' },
    gives: ['1997-08-05', '1997-08-10', '1997-08-19', '1997-08-24'],
  },
  {
    ...{ says: 'a week that begins on Sunday', start: day('1997-08-05'), end: day('1997-08-06') },
    rule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU',
    ...{ from: '1997-08-01T00:00Z', to: '1997-10-01T00:00Z' },
    gives: ['1997-08-05', '1997-08-17', '1997-08-19', '1997-08-31'],
  },
  {
    ...{ says: 'one that was cancelled', start: timed('2027-05-01T10:00', VIENNA) },
    ...{ rule: 'FREQ=DAILY;COUNT=3', from: '2027-05-01T00:00Z', to: '2027-06-01T00:00Z' },
    except: [timed('2027-05-02T10:00', VIENNA)],
    gives: ['2027-05-01T08:00Z', '2027-05-03T08:00Z'],
  },
  {
    ...{ says: 'one that was added', start: timed('2027-05-01T10:00', VIENNA) },
    ...{ rule: 'FREQ=DAILY;COUNT=2', from: '2027-05-01T00:00Z', to: '2027-06-01T00:00Z' },
    also: [timed('2027-05-20T18:00', VIENNA)],
    gives: ['2027-05-01T08:00Z', '2027-05-02T08:00Z', '2027-05-20T16:00Z'],
  },
  {
    ...{
      says: 'over midnight',
      start: timed('2027-05-01T23:00', 'UTC'),
      end: timed('2027-05-02T01:00', 'UTC'),
    },
    ...{ rule: 'FREQ=DAILY', from: '2027-05-04T00:00Z', to: '2027-05-05T00:00Z' },
    gives: ['2027-05-03T23:00Z', '2027-05-04T23:00Z'],
  },
  {
    ...{ says: 'counted from long before', start: timed('2027-01-01T08:00', 'UTC') },
    ...{ rule: 'FREQ=DAILY;COUNT=60', from: '2027-02-28T00:00Z', to: '2027-04-01T00:00Z' },
    gives: ['2027-02-28T08:00Z', '2027-03-01T08:00Z'],
  },
  {
    ...{ says: 'the last day of a month, since long ago', start: day('2001-01-31'), end: day('2001-02-01') },
    ...{ rule: 'FREQ=MONTHLY;BYMONTHDAY=-1', from: '2027-01-01T00:00Z', to: '2027-04-01T00:00Z' },
    gives: ['2027-01-31', '2027-02-28', '2027-03-31'],
  },
];

for (const f of FIXTURES)
  test(`time.recurrence: ${f.says}`, () => {
    const hour = (t: EventTime): EventTime =>
      t.kind === 'timed' ? { ...t, at: `${t.at.slice(0, 14)}30` } : t;
    const got = instancesOf(
      {
        ...{ start: f.start, end: f.end ?? hour(f.start), rule: parseRule(f.rule) },
        ...{ except: new Set((f.except ?? []).map(keyOf)), also: f.also ?? [] },
      },
      { start: Date.parse(f.from), end: Date.parse(f.to) },
      'UTC',
    );
    assert.deepEqual(
      got.map(({ start: s }) =>
        s.kind === 'all_day' ? s.date : new Date(instantOf(s.at, s.timeZone)).toISOString(),
      ),
      f.gives.map((x) => (x.includes('T') ? new Date(x).toISOString() : x)),
    );
  });

test('time.recurrence: there are 24 fixtures, and an event lasts as long as the first of its series', () => {
  assert.equal(FIXTURES.length, 24);
  // Two hours are two hours, also in the night in which the clock shows three.
  const night = { start: timed('2027-03-26T23:00', VIENNA), end: timed('2027-03-27T04:00', VIENNA) };
  assert.deepEqual(lasting(night, timed('2027-03-27T23:00', VIENNA)), timed('2027-03-28T05:00', VIENNA));
  // In another zone the whole of it is there, but for a flight, whose end has a zone of its own.
  const [begins, ends] = [timed('2027-01-19T08:00', 'UTC'), timed('2027-01-19T13:00', 'UTC')];
  assert.deepEqual(lasting(night, begins), ends);
  const flight = {
    start: timed('2027-01-19T08:00', VIENNA),
    end: timed('2027-01-19T10:00', 'Europe/London'),
  };
  assert.deepEqual(lasting(flight, begins), timed('2027-01-19T11:00', 'Europe/London'));
  const trip = { start: day('2027-03-01'), end: day('2027-03-04') };
  assert.deepEqual(lasting(trip, day('2027-03-27')), day('2027-03-30'));
});

test('time.recurrence: a rule that nobody can keep is refused and never read as another one', () => {
  for (const [rule, code] of [
    ['FREQ=HOURLY', 'unsupported'],
    ['FREQ=DAILY;BYHOUR=9', 'unsupported'],
    ['FREQ=YEARLY;BYWEEKNO=20', 'unsupported'],
    ['FREQ=WEEKLY;BYDAY=2MO', 'unsupported'],
    ['RRULE:FREQ=DAILY\nRRULE:FREQ=WEEKLY', 'unsupported'],
    ['FREQ=DAILY;COUNT=2;UNTIL=20270101', 'invalid_argument'],
    ['FREQ=WEEKLY;BYDAY=XX', 'invalid_argument'],
    ['FREQ=MONTHLY;BYMONTHDAY=32', 'invalid_argument'],
    ['every Monday', 'invalid_argument'],
    ['FREQ=DAILY;UNTIL=20271399', 'invalid_argument'],
    ['FREQ=DAILY;UNTIL=20270101T996000Z', 'invalid_argument'],
    ['FREQ=MONTHLY;BYDAY=0MO', 'invalid_argument'],
  ] as const)
    assert.throws(() => parseRule(rule), { code }, rule);
});

test('time.recurrence: the words of Microsoft say the same rule, and what they cannot say is refused', () => {
  const start = timed('2027-04-01T23:30', VIENNA);
  const back = (text: string): Rule | null => ruleOfGraph(graphRule(parseRule(text), start));
  for (const text of [
    'RRULE:FREQ=DAILY;INTERVAL=2;COUNT=5',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
    'RRULE:FREQ=MONTHLY;BYMONTHDAY=15',
    'RRULE:FREQ=MONTHLY;BYDAY=-1FR',
    'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1',
    'RRULE:FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=1',
  ]) {
    const rule = back(text);
    assert.equal(rule === null ? null : ruleText(rule), text);
  }
  for (const text of [
    'FREQ=MONTHLY;BYMONTHDAY=1,15',
    'FREQ=MONTHLY;BYMONTHDAY=31',
    'FREQ=MONTHLY;BYDAY=1MO,1TU',
    'FREQ=YEARLY;BYMONTHDAY=1',
  ])
    assert.throws(() => graphRule(parseRule(text), start), { code: 'unsupported' }, text);
  // An end at 21:00 in UTC lies before the time of the event on that day, so the day itself has none.
  const range = graphRule(parseRule('FREQ=DAILY;UNTIL=20270405T210000Z'), start)['range'];
  assert.deepEqual(range, {
    ...{ startDate: '2027-04-01', type: 'endDate', endDate: '2027-04-04', recurrenceTimeZone: VIENNA },
  });
});

test('time.recurrence: whoever can ask the service does not guess at a time that the clocks skip', () => {
  const start = timed('2027-03-27T02:30', VIENNA);
  const series = { start, end: start, rule: parseRule('FREQ=DAILY'), except: new Set<string>(), also: [] };
  const over = { start: Date.parse('2027-03-27T00:00Z'), end: Date.parse('2027-03-30T00:00Z') };
  assert.throws(() => instancesOf(series, over, VIENNA, { isStrict: true }), NotSaid);
  const later = { start: Date.parse('2027-04-01T00:00Z'), end: Date.parse('2027-04-03T00:00Z') };
  assert.equal(instancesOf(series, later, VIENNA, { isStrict: true }).length, 2);
  // What one look works out has an end.
  const budget = newBudget(100);
  assert.throws(() => instancesOf(series, { start: 0, end: 9e14 }, VIENNA, { budget }), TooMuch);
});

test('time.recurrence: Microsoft gets the last day by the clock of the series, however its end is written', () => {
  const start = timed('2027-03-01T21:00', 'America/New_York');
  const last = (until: string): unknown =>
    (graphRule(parseRule(`FREQ=DAILY;UNTIL=${until}`), start)['range'] as { endDate: string }).endDate;
  assert.equal(last('20270401T233000'), '2027-04-01');
  assert.equal(last('20270402T013000Z'), '2027-04-01');
  assert.equal(last('20270401'), '2027-04-01');
  // On the night in which half past two comes twice, the first one is meant, and it is over by one o'clock in UTC.
  const night = (until: string): unknown =>
    (
      graphRule(parseRule(`FREQ=DAILY;UNTIL=${until}`), timed('2027-10-25T02:30', VIENNA))['range'] as {
        endDate: string;
      }
    ).endDate;
  assert.deepEqual(
    ['20271031T010000Z', '20271031T003000Z', '20271031T002959Z', '20271030T003000Z'].map(night),
    ['2027-10-31', '2027-10-31', '2027-10-30', '2027-10-30'],
  );
  // And what Microsoft says is read only where it makes sense.
  const range = { type: 'noEnd', startDate: '2027-03-01' };
  assert.equal(
    ruleOfGraph({ pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 99 }, range }),
    null,
  );
});

test('time.recurrence_moved: moving Monday and Sunday together keeps them in the same fortnight', () => {
  const original = parseRule('FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=MO,SU');
  const start = day('2027-03-02');
  const moved = movedRule(original, day('2027-03-01'), start);
  assert.ok(moved);
  const range = { start: Date.parse('2027-03-01T00:00Z'), end: Date.parse('2027-04-01T00:00Z') };
  const rule = parseRule(ruleText(moved));
  const series = { start, end: day('2027-03-03'), rule, except: new Set<string>(), also: [] };
  assert.deepEqual(
    instancesOf(series, range, 'UTC').map((i) => i.key),
    ['2027-03-02', '2027-03-08', '2027-03-16', '2027-03-22'],
  );
  assert.deepEqual(ruleOfGraph(graphRule(rule, start)), rule);
});

test('time.recurrence_moved: a series that moves keeps its days and its last event', () => {
  const nine = timed('2027-03-04T09:00', 'Europe/Vienna');
  const moved = (rule: string, to: EventTime): string | null => {
    const r = movedRule(parseRule(rule), nine, to);
    return r === null ? null : ruleText(r);
  };
  for (const [rule, to, then] of [
    // Later on the last day than the end that was said for nine o'clock.
    ['FREQ=DAILY;UNTIL=20270310T080000Z', '2027-03-04T15:00', 'RRULE:FREQ=DAILY;UNTIL=20270310T225959Z'],
    ['FREQ=DAILY;UNTIL=20270310T080000Z', '2027-03-05T09:00', 'RRULE:FREQ=DAILY;UNTIL=20270311T225959Z'],
    // The end is after the clocks went forward.
    ['FREQ=DAILY;UNTIL=20270331T070000Z', '2027-03-04T15:00', 'RRULE:FREQ=DAILY;UNTIL=20270331T215959Z'],
    ['FREQ=WEEKLY;BYDAY=TH,SU', '2027-03-05T09:00', 'RRULE:FREQ=WEEKLY;BYDAY=FR,MO'],
    ['FREQ=WEEKLY;BYDAY=TH,MO', '2027-03-03T09:00', 'RRULE:FREQ=WEEKLY;BYDAY=WE,SU'],
    ['FREQ=MONTHLY;BYDAY=1TH', '2027-03-04T15:00', 'RRULE:FREQ=MONTHLY;BYDAY=1TH'],
    ['FREQ=MONTHLY;BYDAY=1TH', '2027-03-05T09:00', null],
    ['FREQ=WEEKLY;COUNT=5', '2027-03-06T09:00', 'RRULE:FREQ=WEEKLY;COUNT=5'],
  ] as const)
    assert.equal(moved(rule, timed(to, 'Europe/Vienna')), then, `${rule} to ${to}`);
});
