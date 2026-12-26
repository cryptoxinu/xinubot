import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type OpenNow, openAt, rulesOf } from '../../src/lookups/places/hours.ts';

/** 9 March 2027 is a Tuesday. */
const at = (text: string, time: string): OpenNow =>
  openAt(rulesOf(text) ?? assert.fail(`not understood: ${text}`), Temporal.PlainDateTime.from(time));
const short = (text: string, time: string): string => {
  const o = at(text, time);
  const when = (x: { minutes: number; inDays: number }): string => `${x.inDays}d ${x.minutes / 60}`;
  const { until, opens } = o;
  return [o.state, until === 'always' ? 'always' : until && when(until), opens && when(opens), o.why]
    .filter((x) => x !== undefined)
    .join(' ');
};

test('hours.plain: days, breaks, nights and days off', () => {
  const SHOP = 'Mo-Fr 08:00-12:30,14:00-18:30; Sa 09:00-13:00; PH off';
  assert.equal(short(SHOP, '2027-03-09T12:29'), 'open 0d 12.5');
  assert.equal(short(SHOP, '2027-03-09T12:30'), 'closed 0d 14', 'the minute at which it closes');
  assert.equal(short(SHOP, '2027-03-13T13:00'), 'closed 2d 8', 'from Saturday to Monday');
  const BAR = 'Tu-Th 18:00-01:00; Fr,Sa 18:00-03:00; Su,Mo off';
  assert.equal(short(BAR, '2027-03-10T00:30'), 'open 0d 1', 'the night of Tuesday reaches into Wednesday');
  assert.equal(short(BAR, '2027-03-14T02:59'), 'open 0d 3');
  assert.equal(short(BAR, '2027-03-14T03:00'), 'closed 2d 18');
  assert.equal(short('24/7', '2027-03-09T03:00'), 'open always');
  assert.equal(short('Mo-Su 00:00-24:00', '2027-03-09T03:00'), 'open always');
  assert.equal(short('Mo-Su 00:00-02:00, 07:00-23:59', '2027-03-09T03:00'), 'closed 0d 7');
  assert.equal(short('Sa-Mo 10:00-16:00', '2027-03-08T11:00'), 'open 0d 16', 'over the end of the week');
  assert.equal(short('08:00-20:00; Su closed', '2027-03-14T11:00'), 'closed 1d 8');
  assert.equal(
    short('Apr-Sep Mo-Su 09:00-20:00; Oct-Mar Mo-Su 09:00-17:00', '2027-03-09T18:00'),
    'closed 1d 9',
  );
  assert.equal(short('Mo-Fr 09:00-17:00, Sa 10:00-12:00', '2027-03-13T11:00'), 'open 0d 12');
});

test('hours.unknown: what is not understood as a whole is not read at all', () => {
  for (const text of [
    ...['sunrise-sunset', 'Mo-Fr 08:00+', 'Mo-Fr 08:00-18:00 "by appointment"', 'week 1-10 Mo 08:00-10:00'],
    ...[
      'SH off',
      'Mo[1] 10:00-12:00',
      'Mo-Fr 8-18',
      'Mo-Fr 25:00-26:00',
      'Mo-Fr 08:00-18:00; Sa',
      'open',
      '',
    ],
    ...['Mo-Fr 08:00-18:00 || Sa 10:00-12:00', 'easter off', 'Dec 24 off', `Mo ${'08:00-09:00,'.repeat(30)}`],
  ])
    assert.equal(rulesOf(text), null, text);
});

test('hours.holiday: nobody is sent to a door that may be closed on a holiday', () => {
  // 25 December 2026 is a Friday.
  assert.equal(short('Mo-Fr 08:00-18:00', '2026-12-25T10:00'), 'unknown holiday');
  assert.equal(short('Mo-Fr 08:00-18:00; PH off', '2026-12-25T10:00'), 'unknown holiday');
  assert.equal(short('24/7', '2026-12-25T10:00'), 'open always');
  assert.equal(short('Mo-Su,PH 08:00-18:00', '2026-12-25T10:00'), 'open 0d 18');
  assert.equal(short('Mo-Th 08:00-18:00', '2026-12-25T10:00'), 'closed 3d 8', 'closed is closed either way');
  assert.equal(short('Mo-Fr 08:00-18:00', '2026-12-24T19:00'), 'closed', 'and it does not promise the 25th');
});
