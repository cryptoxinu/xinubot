import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReminderAnswer, ReminderCard } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import { clockConfirmed } from '../../src/gateway/owner-act.ts';
import { putNotice } from '../../src/engine/health.ts';
import { automation, every } from '../support/automations.ts';
import { automationApp } from '../support/automation-app.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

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
/** The OK to the notice about the clock. */
const decides = ({ b }: SchedulerLab): void =>
  b.tx((x) => {
    clockConfirmed(x, b.phone.deviceId, b.clock.now());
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
  assert.deepEqual(lab.notices('clock_wrong'), []);
  await lab.pass(2 * MINUTE, MINUTE);
  const [said, ...more] = lab.notices('clock_wrong');
  assert.match(said ?? '', /it has shown 18 January 2028.* reminders and work that repeat may stay away/);
  assert.deepEqual(more, [], 'once, though nothing was spent under the wrong date');
  decides(lab);
  await lab.pass(MINUTE);
  assert.ok(b.cards('notice').every((c) => c.body['code'] !== 'clock_wrong' || c.state !== 'open'));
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

test('clock.ahead: work of every hour goes on after a clock that ran ahead for a while', async (t) => {
  const lab = await schedulerLab(t);
  // The notice needs a thread to stand in.
  lab.b.thread();
  await lab.make(automation({ trigger: every('0 * * * *') }));
  lab.b.clock.set(30 * DAY);
  await lab.pass(5 * MINUTE, MINUTE);
  lab.b.clock.set(-30 * DAY);
  await lab.pass(2 * MINUTE, MINUTE);
  const { length } = lab.scripts.seen;
  assert.equal(lab.notices('clock_wrong').length, 1);
  decides(lab);
  await lab.pass(3 * HOUR, HOUR);
  assert.equal(lab.scripts.seen.length, length + 3);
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

test('clock.behind: only the OK to its notice moves the time back, and nothing comes twice', async (t) => {
  const x = await wholeDaemon(t, [says('Hello.')]);
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-5).join(''));
  const app = automationApp(x.phone);
  const come = (text: string) =>
    x.rows("SELECT id FROM cards WHERE kind = 'reminder' AND json_extract(body, '$.text') = ?", text).length;
  let n = 0;
  /** One more reminder is made and comes, so the scheduler has looked at everything that is due. */
  const looks = async (): Promise<void> => {
    const text = `Look ${++n}`;
    await app.remind({ text, at: '1m' });
    x.later(2 * MINUTE);
    await app.remind({ text: 'Later', at: '20d' });
    await until(text, () => come(text) === 1);
  };
  const open = () =>
    x.rows(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = 'clock_wrong'",
    );
  const facts = () => [
    x.rows("SELECT value FROM meta WHERE key = 'trusted_time'"),
    x.rows('SELECT * FROM periods ORDER BY kind, opens'),
    x.rows("SELECT trigger_key, due_at FROM occurrences WHERE trigger_key LIKE 'l:%' ORDER BY id"),
  ];
  x.later(10 * DAY);
  // Six hours ago on the clock of the owner, so that it does not come while the test runs.
  const now = Temporal.Instant.fromEpochMilliseconds(x.host.clock.now());
  const local = now.toZonedDateTimeISO(x.store.readTx(ownerZone)).subtract({ hours: 6 });
  const at = local.toPlainTime().toString({ smallestUnit: 'minute' });
  const { slug } = await app.remind({ text: 'Stretch', every: 'day', at });
  x.later(DAY);
  await looks();
  assert.equal(come('Stretch'), 1);
  assert.equal(await x.ask(await x.thread(), 'Hello'), 'succeeded');
  const before = facts();

  x.setClock(-3 * DAY);
  await looks();
  const [notice] = open();
  const other = x.store.tx((tx) => putNotice(tx, { code: 'something_else', text: 'Look at this.' }));
  await x.phone.answer(other ?? assert.fail(), { action: 'ack' });
  assert.deepEqual(facts(), before, 'an answer to another card is no word about the clock');
  assert.equal(open().length, 1);
  x.setClock(3 * DAY);
  await looks();
  assert.equal(come('Stretch'), 1);
  assert.deepEqual(open(), [], `the notice ${String(notice?.['id'])} is over by itself`);
  assert.equal(facts()[1]?.length, before[1]?.length, 'no day opened anew');

  // It ran ahead: with the OK everything is right again.
  x.setClock(30 * DAY);
  await looks();
  assert.equal(come('Stretch'), 2, 'too early');
  x.setClock(-30 * DAY);
  await looks();
  const next = () =>
    Number(x.rows('SELECT next_due_at FROM automations WHERE slug = ?', slug)[0]?.['next_due_at']);
  assert.ok(next() > x.host.clock.now() + 20 * DAY);
  await x.phone.answer(String(open()[0]?.['id']), { action: 'ack' });
  assert.ok(next() <= x.host.clock.now() + DAY + HOUR);
  assert.deepEqual(open(), []);
});
