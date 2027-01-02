import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CalendarEvent } from '../../src/connectors/calendar/index.ts';
import { timedAt } from '../../src/connectors/calendar/time.ts';
import { conflictsIn, isOpenInvitation, meetingOf } from '../../src/finders/kinds/calendar.ts';
import { NOW, ZONE } from './support/read.ts';

const HOUR = 60 * 60_000;
const event = (id: string, more: Partial<CalendarEvent> = {}): CalendarEvent => {
  const [startUtc, endUtc] = [NOW + 5 * HOUR, NOW + 6 * HOUR];
  const at = (ms: number): CalendarEvent['start'] => timedAt(ms, 'UTC');
  return {
    ...{
      id,
      seriesId: null,
      version: '1',
      title: id,
      start: at(startUtc),
      end: at(endUtc),
      startUtc,
      endUtc,
    },
    ...{ isMine: true, attendees: [], attendeesKnown: true, rooms: [], status: 'confirmed', isFree: false },
    ...{ accountId: 'acc_1', calendarId: 'main', hidden: [] },
    ...more,
  };
};
const from = (address: string, more: Partial<CalendarEvent> = {}): Partial<CalendarEvent> => ({
  ...{ isMine: false, organiser: address, myResponse: 'none' },
  attendees: [
    { address, name: 'Your Bank', response: 'accepted' },
    { address: 'sam@home.example', response: 'none', isMe: true },
  ],
  ...more,
});

test('finders.invitation: only one that somebody else made and that has no answer is open', () => {
  assert.ok(!isOpenInvitation(event('mine')));
  assert.ok(isOpenInvitation(event('theirs', from('x@else.example'))));
  assert.ok(!isOpenInvitation(event('theirs', from('x@else.example', { myResponse: 'accepted' }))));
});

test('finders.stranger_event: a clash with what a stranger put there is a row, and says whose it is', () => {
  const clock = { now: NOW, zone: ZONE };
  const mine = { e: event('Dentist'), space: 'personal' };
  const theirs = { e: event('Call me', from('x@else.example')), space: 'personal' };
  const [known] = conflictsIn([mine, theirs], clock);
  assert.equal(known?.fields.isStranger, undefined);
  const [strange, ...more] = conflictsIn([mine, { ...theirs, isStrange: true }], clock);
  assert.equal(more.length, 0);
  assert.equal(strange?.fields.isStranger, true);
  assert.match(strange.why, /“Call me” is an invitation from x@else\.example that you have not answered\.$/);
  // The name on the sheet is one that they chose, so their address stands beside it.
  const sheet = meetingOf(
    { ...theirs, isStrange: true },
    { ...clock, lines: [], sources: [], isFirst: true },
  );
  assert.equal(sheet.fields.isStranger, true);
  assert.match(sheet.why, /Your Bank \(x@else\.example\)/);
});
