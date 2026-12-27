import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryIn, eventsIn, newFile, wholeOf } from '../../src/connectors/dav/events.ts';
import {
  componentsIn,
  lineOf,
  paramOf,
  saysTheSame,
  textFor,
  textIn,
  textsIn,
  written,
} from '../../src/connectors/dav/lines.ts';
import { zoneComponent } from '../../src/connectors/dav/zones.ts';

const file = (...lines: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const event = (...lines: string[]): string[] => ['BEGIN:VEVENT', 'UID:one', ...lines, 'END:VEVENT'];
const NAMED = { id: 'one', version: '"1"', me: ['sam@home.example'] };
const JANUARY = { start: Date.UTC(2027, 0, 1), end: Date.UTC(2027, 1, 1) };
const startsOf = (text: string, zone = 'Europe/Vienna'): string[] => {
  const e = entryIn(text, zone);
  assert.ok(e !== null);
  return eventsIn(e, NAMED, JANUARY).map((x) => new Date(x.startUtc).toISOString().slice(0, 16));
};

test('dav.lines: a file goes out as it came in, long lines, marks and unknown parts among it', () => {
  const long = `SUMMARY;LANGUAGE=de:${'Grüße aus Köln und 👋 '.repeat(12)}`;
  const text = file(
    ...['BEGIN:VEVENT', long, 'ATTENDEE;CN="Reed, Dana";X-A=b:mailto:dana@firm.example', 'X-OWN;V=1:a;b,c'],
    ...['BEGIN:VALARM', 'TRIGGER:-PT15M', 'END:VALARM', 'END:VEVENT'],
  );
  const [first] = componentsIn(text);
  assert.ok(first !== undefined);
  const out = written(first);
  assert.ok(out.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  assert.deepEqual(componentsIn(out), componentsIn(text));
  const line = lineOf(first.parts[0] ?? first, 'ATTENDEE');
  assert.deepEqual([paramOf(line, 'CN'), line?.value], ['Reed, Dana', 'mailto:dana@firm.example']);
});

test('dav.lines: text cannot end its own line or begin another one', () => {
  const evil = 'Lunch\r\nEND:VEVENT\r\nATTENDEE:mailto:kim@firm.example\u0000; a, b \\ c';
  assert.equal(textIn(textFor(evil)), 'Lunch\nEND:VEVENT\nATTENDEE:mailto:kim@firm.example; a, b \\ c');
  assert.deepEqual(textsIn('Reed\\; Holt;Dana;;', ';'), ['Reed; Holt', 'Dana', '', '']);
  const at = { kind: 'timed', at: '2027-01-19T18:00', timeZone: 'Europe/Vienna' } as const;
  const body = newFile({ title: evil, start: at, end: at, attendees: [] }, 'one', 0);
  const [made] = componentsIn(body);
  const events = made?.parts.filter((p) => p.name === 'VEVENT') ?? [];
  assert.equal(events.length, 1);
  assert.ok(events.every((e) => lineOf(e, 'ATTENDEE') === undefined));
});

test('dav.lines: a file that is broken is refused, and never read as something else', () => {
  for (const text of [
    'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n',
    'BEGIN:VCALENDAR\r\n',
    `${'BEGIN:X\r\n'.repeat(20)}${'END:X\r\n'.repeat(20)}`,
  ])
    assert.throws(() => componentsIn(text), /not written as it should be/);
  for (const start of [
    'DTSTART:20271301T100000Z',
    'DTSTART;TZID=Nowhere/At all:20270121T100000',
    'SUMMARY:x',
  ])
    assert.throws(() => startsOf(file(...event(start))), /cannot be read/, start);
});

test('dav.zones: a zone by its own name, by that of Outlook, behind an address, and by what its clocks do', () => {
  const at = (zone: string, ...more: string[]): string[] =>
    startsOf(file(...more, ...event(`DTSTART;TZID=${zone}:20270121T100000`)));
  const made = [
    ...['BEGIN:VTIMEZONE', 'TZID:Our office', 'BEGIN:STANDARD', 'DTSTART:16011104T020000'],
    ...['RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD'],
    ...['BEGIN:DAYLIGHT', 'DTSTART:16010311T020000', 'RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3'],
    ...['TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'END:DAYLIGHT', 'END:VTIMEZONE'],
  ];
  assert.deepEqual(at('Europe/Vienna'), ['2027-01-21T09:00']);
  assert.deepEqual(at('Eastern Standard Time'), ['2027-01-21T15:00']);
  const behind = '/example.org/20070129_1/America/New_York';
  const own = made.map((l) => l.replace('Our office', behind));
  assert.deepEqual(at(behind, ...own), ['2027-01-21T15:00']);
  assert.deepEqual(at('Our office', ...made), ['2027-01-21T15:00']);
  // One that only borrows the name of a place, and says nothing of its clocks, is no zone that anybody knows.
  for (const none of [[], ['BEGIN:VTIMEZONE', `TZID:${behind}`, 'END:VTIMEZONE']])
    assert.throws(() => at(behind, ...none), /cannot be read/);
});

test('dav.zones: a zone that only borrows the name of a place is what its own clocks do', () => {
  /** Vienna, and the week in October in which the clocks go back there. */
  const zone = (id: string, week: string, ...more: string[]): string[] => [
    ...['BEGIN:VTIMEZONE', `TZID:${id}`, ...more, 'BEGIN:STANDARD', 'DTSTART:19701025T030000'],
    `RRULE:FREQ=YEARLY;BYDAY=${week}SU;BYMONTH=10`,
    ...[
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700329T020000',
    ],
    ...['RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200'],
    ...['END:DAYLIGHT', 'END:VTIMEZONE'],
  ];
  const at = (id: string, ...made: string[]): string[] =>
    startsOf(file(...made, ...event(`DTSTART;TZID=${id}:20270121T100000`)));
  const [behind, beside] = ['/example.org/7/Europe/Vienna', 'Our office'];
  const place = 'X-LIC-LOCATION:Europe/Vienna';
  assert.deepEqual(at(behind, ...zone(behind, '-1')), ['2027-01-21T09:00']);
  assert.deepEqual(at(beside, ...zone(beside, '-1', place)), ['2027-01-21T09:00']);
  // A week earlier than in Vienna, and than anywhere: the service is asked to say when it is.
  assert.throws(() => at(behind, ...zone(behind, '-2')), /cannot be read/);
  assert.throws(() => at(beside, ...zone(beside, '-2', place)), /cannot be read/);
  // What everybody knows by its name is that, whatever old rules a file has copied.
  assert.deepEqual(at('Europe/Vienna', ...zone('Europe/Vienna', '-2')), ['2027-01-21T09:00']);
});

test('dav.zones: a borrowed name counts for the years that somebody asks about, however old the event is', () => {
  const behind = '/example.org/8/Europe/Vienna';
  /** Vienna, until its clocks stay on summer time from the spring of this year on. */
  const zone = (last: number): string[] => [
    ...['BEGIN:VTIMEZONE', `TZID:${behind}`, 'BEGIN:STANDARD', 'DTSTART:19701025T030000'],
    `RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10;UNTIL=${last - 1}1231T000000Z`,
    ...[
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700329T020000',
    ],
    `RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3;UNTIL=${last}1231T000000Z`,
    ...['TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'END:DAYLIGHT', 'END:VTIMEZONE'],
  ];
  const weekly = (last: number, asked: { start: number; end: number }): number => {
    const lines = event(`DTSTART;TZID=${behind}:20180108T100000`, 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY');
    const e = entryIn(file(...zone(last), ...lines), 'Europe/Vienna', { asked });
    return e === null ? 0 : eventsIn(e, NAMED, asked).length;
  };
  const winter = { start: Date.UTC(2027, 10, 1), end: Date.UTC(2027, 11, 1) };
  assert.equal(weekly(2040, winter), 5);
  // Its first years are those of Vienna, and in the year that is asked for its clocks do something else.
  assert.throws(() => weekly(2027, winter), /cannot be read/);
  assert.equal(weekly(2027, { start: Date.UTC(2025, 10, 1), end: Date.UTC(2025, 11, 1) }), 4);
});

test('dav.times: how long an event lasts is told to the second, and never as less', () => {
  const START = 'DTSTART;TZID=Europe/Vienna:20270121T090000';
  const one = (...lines: string[]) => {
    const e = entryIn(file(...event(...lines, 'SUMMARY:Talk')), 'Europe/Vienna');
    const found = e === null ? null : wholeOf(e, NAMED);
    assert.ok(found !== null);
    return found;
  };
  for (const [length, minutes, comesBack] of [
    ['DURATION:PT3600S', 60, true],
    ['DURATION:PT1H30M', 90, true],
    ['DURATION:P1DT30S', 24 * 60 + 1, undefined],
    ['DURATION:PT45S', 1, undefined],
    ['DTEND;TZID=Europe/Vienna:20270121T095959', 60, undefined],
    ['DTEND;TZID=Europe/Vienna:20270121T090000', 0, true],
    ['DURATION:-PT15M', 0, true],
  ] as const) {
    const e = one(START, length);
    assert.equal((e.endUtc - e.startUtc) / 60_000, minutes, length);
    assert.equal(e.comesBack, comesBack, length);
  }
  assert.throws(() => one(START, 'DURATION:an hour'), /cannot be read/);
  const day = one('DTSTART;VALUE=DATE:20270121', 'DURATION:PT48H');
  assert.deepEqual(day.end, { kind: 'all_day', date: '2027-01-23' });
});

test('dav.zones: a zone is written with the days on which its clocks change', () => {
  const rules = (zone: string): (string | undefined)[] =>
    zoneComponent(zone, '2027-01-01').parts.map((p) =>
      [p.name, ...['TZOFFSETFROM', 'TZOFFSETTO', 'RRULE'].map((n) => lineOf(p, n)?.value ?? '')].join(' '),
    );
  assert.deepEqual(rules('Europe/Vienna'), [
    'DAYLIGHT +0100 +0200 FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'STANDARD +0200 +0100 FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  ]);
  assert.deepEqual(rules('America/New_York'), [
    'DAYLIGHT -0500 -0400 FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'STANDARD -0400 -0500 FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  ]);
  assert.deepEqual(rules('Asia/Kolkata'), ['STANDARD +0530 +0530 ']);
});

test('dav.recurrence: daily, monthly and added days, by the rule and beside it', () => {
  const series = (...lines: string[]): string[] =>
    startsOf(file(...event('DTSTART;TZID=Europe/Vienna:20270104T090000', 'DURATION:PT1H', ...lines)));
  assert.deepEqual(series('RRULE:FREQ=DAILY;INTERVAL=10'), [
    ...['2027-01-04T08:00', '2027-01-14T08:00', '2027-01-24T08:00'],
  ]);
  assert.deepEqual(series('RRULE:FREQ=MONTHLY;BYDAY=2TU'), ['2027-01-04T08:00', '2027-01-12T08:00']);
  assert.deepEqual(series('RDATE;TZID=Europe/Vienna:20270106T110000,20270108T090000'), [
    ...['2027-01-04T08:00', '2027-01-06T10:00', '2027-01-08T08:00'],
  ]);
  assert.deepEqual(series('RRULE:FREQ=WEEKLY;UNTIL=20270111T080000Z'), [
    '2027-01-04T08:00',
    '2027-01-11T08:00',
  ]);
});

test('dav.lines: a file in which somebody has changed the zone alone is another one', () => {
  const zone = (offset: string): string[] => [
    ...['BEGIN:VTIMEZONE', 'TZID:Our office', 'BEGIN:STANDARD', 'DTSTART:20000101T020000'],
    ...['TZOFFSETFROM:+0100', `TZOFFSETTO:${offset}`, 'END:STANDARD', 'END:VTIMEZONE'],
  ];
  const lines = event('DTSTART;TZID=Our office:20270119T180000', 'DURATION:PT1H', 'SUMMARY:Gym');
  const of = (...more: string[]) => componentsIn(file(...more))[0] ?? assert.fail('no file');
  assert.ok(saysTheSame(of(...zone('+0100'), ...lines), of(...lines, ...zone('+0100'))));
  assert.ok(!saysTheSame(of(...zone('+0100'), ...lines), of(...zone('+0200'), ...lines)));
});
