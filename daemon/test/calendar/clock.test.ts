import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { CalendarEvent } from '../../src/connectors/calendar/index.ts';
import { SERVICES, type ServiceName, done } from '../support/calendar-became.ts';
import { type ClockSide, clockSide } from '../support/calendar-clock.ts';
import { factsOf, textOf } from '../support/calendar-start.ts';

// The clock of an event (R-633, point 8): whether it lasts for days or for hours, where its whole days begin, and its
// seconds. Each case is one of every service, for each of them says these things in another way or not at all.

const each = (
  name: string,
  fn: (s: ClockSide, p: ServiceName) => Promise<void>,
  only: readonly ServiceName[] = SERVICES,
): void => {
  for (const p of only) test(`${name}: ${p}`, async (t) => fn(await clockSide(t, p), p));
};
const minute = (at: number): string => new Date(at).toISOString().slice(0, 16);
const span = (e: CalendarEvent): string[] => [minute(e.startUtc), minute(e.endUtc)];
const by = (s: ClockSide, e: CalendarEvent): JsonObject => ({
  ...{ account: s.account, eventId: e.id, version: e.version },
});

each(
  'clock.whole_day, it begins where it is kept, before a change, after it and after the undo',
  async (s) => {
    const { x } = s;
    s.put({ title: 'Regatta', from: '2027-01-16', to: '2027-01-17', isFar: true });
    // Midnight in Auckland is noon of the day before in Vienna.
    const there = await s.find('Regatta', '2027-01-16');
    assert.deepEqual(span(there), ['2027-01-15T11:00', '2027-01-16T11:00']);
    const w = await x.atWork();
    const c = await x.tool(w, 'update', { ...by(s, there), changes: { start: { date: '2027-01-20' } } });
    assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    await w.end();
    const moved = await s.find('Regatta', '2027-01-20');
    assert.deepEqual(span(moved), ['2027-01-19T11:00', '2027-01-20T11:00']);
    await x.undo();
    assert.deepEqual(span(await s.find('Regatta', '2027-01-16')), span(there));
  },
);

each(
  'clock.day_long, a day is a day where the service says so, also when the clocks go back',
  async (s, p) => {
    const { x } = s;
    const day = { from: '2027-01-16T12:00', to: '2027-01-17T12:00', lasts: 'P1D' };
    s.put({ title: 'Watch', ...day, rule: 'FREQ=WEEKLY' });
    // From noon to noon, and that is 25 hours in this night.
    assert.deepEqual(span(await s.find('Watch', '2027-10-30')), ['2027-10-30T10:00', '2027-10-31T11:00']);

    s.put({ title: 'Shift', ...day });
    const w = await x.atWork();
    const c = await x.tool(w, 'update', {
      ...by(s, await s.find('Shift', '2027-01-16')),
      changes: { start: { at: '2027-10-30T12:00' } },
    });
    assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    await w.end();
    // The others have said from when to when it goes, which is 24 hours.
    assert.deepEqual(span(await s.find('Shift', '2027-10-30')), [
      ...['2027-10-30T10:00', p === 'dav' ? '2027-10-31T11:00' : '2027-10-31T10:00'],
    ]);
  },
);

each(
  'clock.seconds, what is finer than a minute is kept, or the owner is asked before it goes',
  async (s) => {
    const { x } = s;
    s.put({ title: 'Launch', from: '2027-01-19T09:00', to: '2027-01-19T10:00', seconds: 30 });
    const w = await x.atWork();
    const update = async (title: string, changes: JsonObject) =>
      x.tool(w, 'update', { ...by(s, await s.find(title, '2027-01-19')), changes });
    const named = await update('Launch', { title: 'Lift-off' });
    assert.equal(x.actionOf(named).state, 'confirmed', textOf(named));
    assert.deepEqual([s.held('Lift-off'), x.changes().length], ['2027-01-19T08:00:30', 1]);

    const moved = await update('Lift-off', { start: { at: '2027-01-19T15:00' } });
    assert.equal(moved.wait?.needs, 'approval', textOf(moved));
    assert.equal(s.writes(), 1);
    assert.equal(factsOf(await x.answer(w, moved))['done'], 'update');
    assert.equal(s.held('Lift-off'), '2027-01-19T14:00:00');
    assert.equal(x.changes().length, 1, 'no button could bring the seconds back');
    await w.end();
  },
);

each('clock.series, all of it moves to another day, by whichever id somebody names it', async (s, p) => {
  const { x } = s;
  s.put({
    ...{ title: 'Class', from: '2027-01-18T09:00', to: '2027-01-18T10:00', rule: 'FREQ=WEEKLY;BYDAY=MO' },
    ...(p === 'dav' ? { without: '2027-01-25T09:00' } : {}),
  });
  const starts = (...days: string[]): string[] =>
    days.filter((d) => p !== 'dav' || !['2027-01-25', '2027-01-26'].includes(d)).map((d) => `${d}T08:00`);
  assert.deepEqual(await s.starts('Class', '2027-01-18'), starts('2027-01-18', '2027-01-25', '2027-02-01'));
  const one = await s.find('Class', '2027-01-18');
  const whole = await s.byId(`${one.id.slice(0, 9)}${one.seriesId ?? ''}`);
  const w = await x.atWork();
  const args = { ...by(s, whole), scope: 'all', changes: { start: { at: '2027-01-19T09:00' } } };
  assert.equal(factsOf(await done(x, w, 'update', args))['done'], 'update');
  await w.end();
  assert.deepEqual(await s.starts('Class', '2027-01-19'), starts('2027-01-19', '2027-01-26', '2027-02-02'));
});

// What Microsoft does with single days of a series whose rule changes stands nowhere, and a real account has to show it.
each(
  'clock.other_days, a series of which a day was taken out keeps its days, and may go on for longer',
  async (s) => {
    const { x } = s;
    s.put({
      ...{ title: 'Standup', from: '2027-01-18T09:00', to: '2027-01-18T10:00' },
      ...{ rule: 'FREQ=DAILY;COUNT=9', without: '2027-01-21T09:00' },
    });
    const w = await x.atWork();
    const args = { ...by(s, await s.find('Standup', '2027-01-19')), scope: 'all' };
    const other = await x.tool(w, 'update', { ...args, changes: { recurrence: 'FREQ=WEEKLY;COUNT=9' } });
    assert.ok(other.isError, textOf(other));
    assert.match(textOf(other), /single days of this series were/);
    assert.equal(s.writes(), 0);
    const longer = await x.tool(w, 'update', { ...args, changes: { recurrence: 'FREQ=DAILY;COUNT=12' } });
    assert.equal(longer.wait?.needs, 'approval', textOf(longer));
    await w.end();
  },
  ['google', 'dav'],
);
