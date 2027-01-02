import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Act, actOf } from '../../src/reminders/changing.ts';
import { usualParts } from '../../src/reminders/dayparts.ts';
import type { ReminderChange } from '../../src/reminders/form.ts';
import { grammar } from '../../src/reminders/grammar.ts';
import type { Meant } from '../../src/reminders/which.ts';
import type { Automation, TimeTrigger } from '../../src/scheduler/automation.ts';
import type { Stored } from '../../src/scheduler/rows.ts';

const ZONE = 'Europe/Berlin';
const at = (local: string): number =>
  Temporal.PlainDateTime.from(local).toZonedDateTime(ZONE).epochMilliseconds;
/** Monday, 18 January 2027. */
const NOW = at('2027-01-18T14:00');

const once = (next: string): Automation['trigger'] => ({ kind: 'once', at: at(next), wall: next });
const cron = (expr: string, tz = 'owner'): Automation['trigger'] => ({ kind: 'cron', expr, tz });
/** What the sentence does to a reminder with this trigger. `came`: its card stands above, for this time. */
function act(
  say: string,
  trigger: Automation['trigger'],
  o: { came?: string; next?: string; expiresAt?: number } = {},
): Act | null | 'unread' {
  const said = grammar.read(say, NOW, ZONE, usualParts());
  if (said === null || !('change' in said)) return 'unread';
  const { came, next, expiresAt } = o;
  const m: Meant & { a: Automation } = {
    s: { bot: 'atlas', slug: 'r-1' } as Stored,
    a: { trigger, ...(expiresAt === undefined ? {} : { expiresAt }) } as Automation,
    reminder: {
      ...{ slug: 'r-1', text: 'Call Ana', tz: 'owner' },
      nextAt:
        next !== undefined ? at(next) : trigger.kind === 'once' && came === undefined ? trigger.at : null,
    },
    ...(came === undefined ? {} : { firing: { id: 'f', dueAt: at(came) } }),
  };
  return actOf(said.change, said.bare, m, { now: NOW, zone: ZONE });
}
const to = (local: string): Act => ({ do: 'edit', edit: { at: local } });
const every = (expr: string, tz?: string): Act => ({
  ...{ do: 'edit', edit: { trigger: cron(expr, tz) as TimeTrigger } },
});

test('reminders.changes: a time, a day and a shift of one that comes once keep what was not named', () => {
  const evening = once('2027-01-19T20:00');
  assert.deepEqual(act('move it to Friday', evening), to('2027-01-22T20:00'));
  assert.deepEqual(act('make that 21:30', evening), to('2027-01-19T21:30'));
  assert.deepEqual(act('an hour later', evening), to('2027-01-19T21:00'));
  assert.deepEqual(act('30 minutes earlier', evening), to('2027-01-19T19:30'));
  assert.deepEqual(act('push it to next week', evening), to('2027-01-26T20:00'));
  // Whole days keep the hour on the clock, also over the change to summer time.
  assert.deepEqual(act('push it to next week', once('2027-03-25T20:00')), to('2027-04-01T20:00'));
  assert.equal(act('30 minutes earlier', once('2027-01-18T14:20')), null, 'that time is over');
});

test('reminders.changes: a bare hour takes the half of the time it replaces, where that lies ahead', () => {
  assert.deepEqual(act('make that 9 instead', once('2027-01-19T20:00')), to('2027-01-19T21:00'));
  assert.deepEqual(act('make that 5 instead', once('2027-01-19T08:00')), to('2027-01-19T05:00'));
  assert.deepEqual(act('make that 5 instead', once('2027-01-18T20:00')), to('2027-01-18T17:00'));
  assert.equal(act('make that 1 instead', once('2027-01-18T20:00')), null, 'both halves are over');
  assert.deepEqual(act('make that 7 instead', cron('0 20 * * *')), every('0 19 * * *'));
  assert.deepEqual(act('make that 7 instead', cron('30 8 * * 1,4')), every('0 7 * * 1,4'));
});

test('reminders.changes: other days of the week keep the hour, and what code cannot keep is passed on', () => {
  assert.deepEqual(act('only on weekdays', cron('0 10 * * *')), every('0 10 * * 1,2,3,4,5'));
  assert.deepEqual(act('not on Fridays', cron('0 10 * * *')), every('0 10 * * 0,1,2,3,4,6'));
  assert.deepEqual(
    act('only on weekdays', cron('0 10 * * *', 'Asia/Tokyo')),
    every('0 10 * * 1,2,3,4,5', 'Asia/Tokyo'),
  );
  for (const [say, trigger] of [
    ['every other week instead', cron('0 10 * * *')],
    ['not on Fridays', cron('0 10 * * 5')],
    ['not on Fridays', cron('0 10 1 * *')],
    ['only on weekdays', once('2027-01-19T20:00')],
    ['move it to Friday', cron('0 10 * * *')],
    ['an hour later', cron('0 10 * * *')],
    ['make that 5 instead', cron('0 8,20 * * *')],
    ['not next week', once('2027-02-10T10:00')],
  ] as const)
    assert.equal(act(say, trigger), null, say);
});

test('reminders.changes: a span is left out, a pause has an end or none, and every other week counts from the next', () => {
  const daily = cron('0 10 * * *');
  const week = { from: '2027-01-25', to: '2027-01-31' };
  assert.deepEqual(act('not next week', daily), { do: 'skip', span: week });
  assert.deepEqual(act('not next week', once('2027-01-27T15:00')), { do: 'skip', span: week });
  assert.deepEqual(act('pause it', daily), { do: 'pause' });
  assert.deepEqual(act('pause it until March 1', daily), { do: 'pause', until: '2027-03-01' });
  assert.deepEqual(act('pause it until March 1', once('2027-01-19T20:00')), to('2027-03-01T20:00'));
  assert.deepEqual(act('go on with it', daily), { do: 'resume' });
  const weekly = cron('0 10 * * 1');
  assert.deepEqual(act('every other week instead', weekly, { next: '2027-01-25T10:00' }), {
    ...{ do: 'edit', edit: { trigger: { ...weekly, step: { n: 2, of: 'week', from: '2027-01-25' } } } },
  });
  // What has come is the first of the two weeks.
  const came = act('every other week instead', weekly, { came: '2027-01-18T10:00' });
  assert.match(JSON.stringify(came), /"from":"2027-01-18"/);
  // Its end and the days it leaves out stay.
  const holidays = { ...daily, except: ['2027-02-02'] } as Automation['trigger'];
  assert.match(
    JSON.stringify(act('only on weekdays', holidays, { expiresAt: at('2027-03-01T00:00') })),
    /"except":\["2027-02-02"\]/,
  );
  const typed = (change: ReminderChange, trigger = holidays) =>
    actOf(
      ...[change, undefined],
      {
        ...{ s: { bot: 'atlas', slug: 'r-1' } as Stored, firing: undefined as never },
        a: { trigger, expiresAt: at('2027-03-01T00:00') } as Automation,
        reminder: { slug: 'r-1', text: 'Gym', tz: 'owner', nextAt: at('2027-01-19T10:00') },
      },
      { now: NOW, zone: ZONE },
    );
  assert.deepEqual(typed({ rule: 'FREQ=MONTHLY;BYDAY=2TU' }), {
    do: 'edit',
    edit: {
      ...{ every: 'FREQ=MONTHLY;BYDAY=2TU', at: '10:00', except: ['2027-02-02'] },
      last: at('2027-02-28T23:59'),
    },
  });
  // One that was counted ends with its last day, and a new count has nothing of the old one.
  const counted = { ...daily, last: '2027-02-10' } as Automation['trigger'];
  const lastOf = (rule: string): unknown => {
    const done = typed({ rule }, counted);
    return done?.do === 'edit' ? done.edit.last : done;
  };
  assert.equal(lastOf('FREQ=MONTHLY;BYDAY=2TU'), at('2027-02-10T23:59'));
  assert.equal(lastOf('FREQ=MONTHLY;BYDAY=2TU;COUNT=3'), at('2027-02-28T23:59'));
  assert.deepEqual(typed({ rule: '', except: ['2027-01-20'] }), {
    ...{ do: 'edit', edit: { except: ['2027-02-02', '2027-01-20'] } },
  });
});

test('reminders.changes: of one that has come, a word ends this time and "cancel" ends all of them', () => {
  const daily = cron('0 14 * * *');
  const came = { came: '2027-01-18T14:00' };
  for (const say of ['done', 'skip this one', 'not today'])
    assert.deepEqual(act(say, daily, came), { do: 'done', firingId: 'f' }, say);
  assert.deepEqual(act('cancel that', daily, came), { do: 'remove' });
  assert.deepEqual(act('an hour later', daily, came), {
    ...{ do: 'snooze', until: '2027-01-18T15:00', firingId: 'f' },
  });
  assert.deepEqual(act('make that 5 instead', once('2027-01-18T14:00'), came), {
    ...{ do: 'snooze', until: '2027-01-18T17:00', firingId: 'f' },
  });
  assert.equal(act('make that 5 instead', daily, came), null, 'this time or all of them');
  const today = { from: '2027-01-18', to: '2027-01-18' };
  assert.deepEqual(act('not today', once('2027-01-18T14:00'), came), { do: 'skip', span: today });
  // Before it has come "done" is over with a single one, and says nothing sure of one that repeats.
  assert.deepEqual(act('done', once('2027-01-19T20:00')), { do: 'done' });
  assert.equal(act('done', daily), null);
  assert.equal(act('skip this one', daily), null);
});
