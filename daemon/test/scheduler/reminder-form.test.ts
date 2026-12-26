import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReminderAnswer, ReminderCard, RowCondition } from '@xinu/proto';
import { firingIdOf } from '../../src/scheduler/reminder-job.ts';
import type { NewReminder, Reminders } from '../../src/scheduler/reminders.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import { DAY, HOUR, MINUTE, NINE, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const PAID: RowCondition = {
  row: { space: 'personal', tracker: 'bills', key: 'Rent', field: 'status', op: 'is', value: 'paid' },
};
const local = (at: number): string =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO('Europe/Berlin').toString().slice(5, 16);

async function start(t: TestContext) {
  /** What the row says: null while nobody can look. */
  const row: { is: boolean | null } = { is: false };
  const lab = await schedulerLab(t, {
    wire: (h) => h.provide('reminderRows', { check: () => undefined, holds: () => row.is }),
  });
  const { b } = lab;
  const deviceId = b.phone.deviceId;
  const from: Asked = {
    ...{ bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], deviceId, provenance: 'user' },
  };
  const port = (): Reminders => b.port('reminders');
  const cards = () =>
    b.cards('reminder').map((c) => ({ ...(c.body as unknown as ReminderCard), id: c.id, state: c.state }));
  return {
    ...{ lab, b, deviceId, from, cards, row },
    act: <T>(fn: (x: Parameters<Reminders['make']>[0], p: Reminders) => T): T => b.tx((x) => fn(x, port())),
    make: (m: Partial<NewReminder>, own: Partial<Asked> = {}): ReminderAnswer =>
      b.tx((x) =>
        port().make(
          x,
          { space: 'personal', text: 'Pay the rent', when: { at: '2027-01-19T09:00' }, ...m },
          { ...from, ...own },
        ),
      ),
    came: (): string[] => cards().map((c) => local(c.dueAt)),
    open: () => cards().filter((c) => c.state === 'open'),
  };
}

test('reminders.nag: again and again until it is done, so many a day, with one open card', async (t) => {
  const { lab, make, act, came, cards, open, deviceId } = await start(t);
  const made = make({ nag: { everyMinutes: 60, mostADay: 3 } });
  assert.equal(
    made.line,
    'Reminder set for Tuesday, 19 January 2027 at 09:00, Berlin time. It comes again every hour until you say that it is done, at most 3 times a day.',
  );
  await lab.pass(DAY + 6 * HOUR, 15 * MINUTE);
  assert.deepEqual(came(), ['01-19T09:00', '01-19T10:00', '01-19T11:00']);
  await lab.pass(DAY - 5 * HOUR - 30 * MINUTE, 15 * MINUTE);
  assert.deepEqual(came().slice(3), ['01-20T09:00'], 'the next day it goes on at the hour of the first');
  assert.equal(open().length, 1, 'the older cards gave way');
  const firingId = cards().at(-1)?.firingId ?? '';
  act((x, p) => p.done(x, made, firingId, deviceId));
  await lab.pass(3 * DAY, HOUR);
  assert.equal(cards().length, 4, 'nothing says it again');
  assert.equal(lab.stored(made.slug).enabled, false);
  act((x, p) => p.undo(x, made, { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], deviceId }));
  await lab.pass(MINUTE);
  assert.equal(open().length, 1, 'Undo brings it back');
});

test('reminders.nag: not in the quiet hours unless it began in them, across a restart, and only for the owner', async (t) => {
  const { lab, b, make, came } = await start(t);
  make({ when: { at: '2027-01-18T21:00' }, nag: { everyMinutes: 60 } });
  await lab.pass(12 * HOUR + MINUTE, 15 * MINUTE);
  await b.crash(() => undefined);
  await lab.pass(11 * HOUR + MINUTE, 15 * MINUTE);
  assert.deepEqual(came(), ['01-18T21:00', '01-19T07:00', '01-19T08:00']);
  assert.throws(
    () => make({ nag: { everyMinutes: 60 } }, { by: 'bot', provenance: 'bot' }),
    /only the owner can ask/,
  );
});

test('reminders.nag: the next time of the clock takes its place, and the last moment ends it', async (t) => {
  const { lab, make, came } = await start(t);
  make({ when: { every: 'day', at: '10:00' }, nag: { everyMinutes: 600, mostADay: 12 } });
  make({ text: 'Bread', nag: { everyMinutes: 20 }, last: NINE + DAY + 45 * MINUTE });
  await lab.pass(2 * DAY, 10 * MINUTE);
  const all = came().sort();
  assert.deepEqual(all, [
    // Ten hours after 20:00 it is still quiet, so that one waits for the morning.
    ...['01-18T10:00', '01-18T20:00', '01-19T07:00', '01-19T09:00', '01-19T09:20', '01-19T09:40'],
    ...['01-19T10:00', '01-19T20:00', '01-20T07:00'],
  ]);
});

test('reminders.conditions: it does not come while one holds, and comes when nobody can say', async (t) => {
  const { lab, make, cards, row } = await start(t);
  const once = make({ unless: PAID });
  assert.match(once.line, /It does not come when “status” of “Rent” is “paid”\.$/);
  const daily = make({ text: 'Bills', when: { every: 'day', at: '10:00' }, unless: PAID });
  row.is = true;
  await lab.pass(DAY + 2 * HOUR, 30 * MINUTE);
  assert.deepEqual(cards(), []);
  assert.equal(lab.stored(once.slug).enabled, false, 'a single one is over with it');
  row.is = null;
  await lab.pass(DAY, 30 * MINUTE);
  assert.deepEqual(
    cards().map((c) => c.slug),
    [daily.slug],
  );
});

test('reminders.conditions: wanted anyway, one that was kept away comes, and is said again', async (t) => {
  const { lab, make, act, cards, open, row } = await start(t);
  const made = make({ unless: PAID, nag: { everyMinutes: 60 } });
  row.is = true;
  await lab.pass(DAY + MINUTE, HOUR);
  assert.deepEqual([cards(), lab.stored(made.slug).enabled], [[], false]);
  const [kept] = lab.all(made.slug);
  assert.deepEqual([kept?.state, kept?.reason], ['skipped', 'not_now']);
  const firingId = firingIdOf(made, kept?.key ?? '');
  const anyway = (): ReminderAnswer => act((x, p) => p.anyway(x, made, firingId));
  anyway();
  assert.throws(anyway, /has come since/);
  await lab.pass(2 * HOUR + MINUTE, 15 * MINUTE);
  assert.equal(cards().length, 3, 'now, and twice more, though the row says still what it said');
  assert.equal(open().length, 1);
});

test('reminders.conditions: seen to be done, it ends, and Undo holds against the same row', async (t) => {
  const { lab, make, act, cards, open, row, from } = await start(t);
  const made = make({ nag: { everyMinutes: 60 }, doneWhen: PAID });
  await lab.pass(DAY + MINUTE, HOUR);
  assert.equal(open().length, 1);
  assert.equal(
    act((x, p) => p.seenDone(x, made)),
    null,
    'the row does not say so',
  );
  row.is = true;
  assert.ok(act((x, p) => p.seenDone(x, made)));
  assert.deepEqual([open().length, lab.stored(made.slug).enabled], [0, false]);
  act((x, p) => p.undo(x, made, from));
  await lab.pass(HOUR, 10 * MINUTE);
  assert.ok(cards().length >= 2);
  assert.equal(open().length, 1);
});

test('reminders.pause: it fires nothing, makes up for nothing, and Undo holds both ways', async (t) => {
  const { lab, make, act, came, from } = await start(t);
  const made = make({ when: { every: 'day', at: '10:00' } });
  assert.equal(
    act((x, p) => p.pause(x, made, {}, from)).line,
    'This reminder is paused until you let it go on.',
  );
  await lab.pass(3 * DAY, HOUR);
  assert.deepEqual(came(), []);
  const on = act((x, p) => p.resume(x, made, from));
  assert.match(on.line, /The next is on Thursday, 21 January 2027 at 10:00/);
  await lab.pass(2 * HOUR, 30 * MINUTE);
  assert.deepEqual(came(), ['01-21T10:00']);
  act((x, p) => p.pause(x, made, {}, from));
  act((x, p) => p.undo(x, made, from));
  await lab.pass(DAY, HOUR);
  assert.equal(came().length, 2);
  // Until a day, it goes on by itself.
  act((x, p) => p.pause(x, made, { until: '2027-01-25' }, from));
  await lab.pass(4 * DAY, HOUR);
  assert.deepEqual(came().slice(2), ['01-25T10:00', '01-26T10:00'].slice(0, came().length - 2));
  assert.ok(came().length >= 3);
});

test('reminders.skip: a week is left out of one that repeats, and a single one in it moves by the week', async (t) => {
  const { lab, make, act, came, from } = await start(t);
  const weekly = make({ when: { every: '0 10 * * 1' } });
  const single = make({ text: 'Dentist', when: { at: '2027-01-27T15:00' } });
  const next = { from: '2027-01-25', to: '2027-01-31' };
  const left = act((x, p) => p.skip(x, weekly, next, from));
  // Today at ten still stands: it lies before that week.
  assert.equal(left.nextAt, NINE + HOUR);
  assert.match(act((x, p) => p.skip(x, single, next, from)).line, /Wednesday, 3 February 2027 at 15:00/);
  await lab.pass(17 * DAY, 3 * HOUR);
  assert.deepEqual(came(), ['01-18T10:00', '02-01T10:00', '02-03T15:00']);
  assert.throws(() => act((x, p) => p.skip(x, single, next, from)), /done|not come on those days/);
});

test('reminders.edit: another time of day keeps the rule, the end, the days left out and the nag', async (t) => {
  const { make, act, from } = await start(t);
  const made = make({
    when: {
      every: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU',
      at: '09:00',
      until: '2027-03-01',
      except: ['2027-02-02'],
    },
    nag: { everyMinutes: 60 },
  });
  const said = act((x, p) => p.edit(x, made, { nag: { everyMinutes: 30 } }, from));
  assert.match(said.line, /every 2 weeks on Tuesday at 09:00/);
  assert.match(said.line, /every 30 minutes/);
  assert.match(said.line, /does not come after/);
  const bare = act((x, p) => p.edit(x, made, { without: ['nag', 'last'] }, from));
  assert.doesNotMatch(bare.line, /again|does not come after/);
  assert.equal(bare.nextAt, NINE + DAY);
});

test('remind.said_late: what was said on a device that could not reach the Mac counts from then', async (t) => {
  const { make, act, cards, lab, deviceId } = await start(t);
  const said = NINE - 40 * MINUTE;
  assert.equal(make({ when: { at: '60m' }, said }).nextAt, NINE + 20 * MINUTE);
  const gone = make({ text: 'Tea', when: { at: '10m' }, said });
  assert.ok((gone.nextAt ?? 0) <= NINE + MINUTE, 'its time went by, so it comes at once');
  await lab.pass(MINUTE);
  assert.deepEqual(
    cards().map((c) => c.text),
    ['Tea'],
  );
  const again = act((x, p) =>
    p.snooze(x, gone, { until: '1h', deviceId, said: NINE, firingId: cards()[0]?.firingId ?? '' }),
  );
  assert.equal(again.nextAt, NINE + HOUR);
});
