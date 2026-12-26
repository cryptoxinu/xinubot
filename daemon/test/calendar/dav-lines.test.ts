import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryIn, eventsIn, newFile } from '../../src/connectors/dav/events.ts';
import {
  componentsIn,
  lineOf,
  paramOf,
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
  assert.deepEqual(at('/example.org/20070129_1/America/New_York'), ['2027-01-21T15:00']);
  assert.deepEqual(at('Our office', ...made), ['2027-01-21T15:00']);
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
