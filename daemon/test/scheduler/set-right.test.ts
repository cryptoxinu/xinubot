import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReminderAnswer, ReminderCard } from '@xinu/proto';
import { ownerDecided } from '../../src/gateway/owner-act.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

/** A single reminder for tomorrow at nine and one for each day at ten. The clock is Monday at nine. */
async function start(t: TestContext) {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const make = (text: string, when: { at: string; every?: string }): ReminderAnswer =>
    b.tx((x) =>
      b.port('reminders').make(
        x,
        { space: 'personal', text, when },
        {
          ...{ bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], provenance: 'user' },
          deviceId: b.phone.deviceId,
        },
      ),
    );
  const once = make('Call Ana', { at: '2027-01-19T09:00' });
  const daily = make('Stretch', { every: 'day', at: '10:00' });
  return { lab, once, daily };
}
const open = ({ b }: SchedulerLab): [string, number][] =>
  b
    .cards('reminder')
    .filter((c) => c.state === 'open')
    .map((c) => c.body as unknown as ReminderCard)
    .map((c) => [c.text, c.dueAt]);
const decides = ({ b }: SchedulerLab): void =>
  b.tx((x) => {
    ownerDecided(x, b.phone.deviceId, b.clock.now());
  });

test('remind.clock: after a clock that ran a year ahead each one comes at its own time', async (t) => {
  const { lab, once, daily } = await start(t);
  const { b } = lab;
  await b.crash(() => {
    b.clock.set(365 * DAY);
  });
  await lab.pass(MINUTE);
  assert.ok(open(lab).length > 0, 'the wrong clock brings what is not due');
  b.clock.set(-365 * DAY);
  decides(lab);
  assert.deepEqual(open(lab), [], 'what came before its time is put away');
  assert.equal(lab.stored(once.slug).nextDueAt, NINE + DAY);
  assert.equal(lab.stored(daily.slug).nextDueAt, NINE + HOUR);

  await lab.pass(HOUR);
  assert.deepEqual(open(lab), [['Stretch', NINE + HOUR]]);
  await lab.pass(DAY);
  assert.deepEqual(open(lab).sort(), [
    ['Call Ana', NINE + DAY],
    ['Stretch', NINE + HOUR],
    ['Stretch', NINE + DAY + HOUR],
  ]);
  // A decision with a right clock moves nothing, and nothing comes twice.
  const all = b.cards('reminder').length;
  decides(lab);
  await lab.pass(HOUR);
  assert.equal(b.cards('reminder').length, all);
});

test('remind.clock: a Mac that starts in a year of long ago is not believed', async (t) => {
  const { lab } = await start(t);
  const { b } = lab;
  await lab.pass(2 * DAY);
  const come = b.cards('reminder').length;
  b.clock.set(-20 * 365 * DAY);
  decides(lab);
  await lab.pass(MINUTE);
  b.clock.set(20 * 365 * DAY);
  await lab.pass(MINUTE);
  assert.equal(b.cards('reminder').length, come, 'nothing comes a second time');
});
