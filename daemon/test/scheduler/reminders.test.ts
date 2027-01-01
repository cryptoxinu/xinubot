import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReminderAnswer, ReminderCard } from '@xinu/proto';
import type { NewReminder, Reminders } from '../../src/scheduler/reminders.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const TOMORROW = '2027-01-19T09:00';

async function start(t: TestContext, o: Parameters<typeof schedulerLab>[1] = {}) {
  const lab = await schedulerLab(t, o);
  const { b } = lab;
  const deviceId = b.phone.deviceId;
  const from = (own: Partial<Asked> = {}): Asked => ({
    ...{ bot: 'primary', by: 'owner', labels: NO_LABELS, given: [], deviceId, provenance: 'user' },
    ...own,
  });
  const port = (): Reminders => b.port('reminders');
  const r = {
    ...{ lab, b, deviceId, from, port },
    make: (m: Partial<NewReminder> = {}, own?: Partial<Asked>): ReminderAnswer =>
      b.tx((x) =>
        port().make(x, { space: 'personal', text: 'Call Ana', when: { at: TOMORROW }, ...m }, from(own)),
      ),
    act: <T>(fn: (x: Parameters<Reminders['make']>[0], p: Reminders) => T): T => b.tx((x) => fn(x, port())),
    cards: () =>
      b.cards('reminder').map((c) => ({ ...(c.body as unknown as ReminderCard), id: c.id, state: c.state })),
  };
  return r;
}
const id = (m: ReminderAnswer) => ({ bot: m.bot, slug: m.slug });
const states = (lab: SchedulerLab, m: ReminderAnswer) => lab.states(m.slug);

test('remind.once: it comes at its time, once, with its text, and costs no model call', async (t) => {
  const { lab, b, make, cards } = await start(t);
  const made = make();
  assert.equal(made.line, 'Reminder set for Tuesday, 19 January 2027 at 09:00, Berlin time.');
  assert.equal(made.nextAt, NINE + DAY);
  assert.equal(lab.stored(made.slug).authority?.by, 'free');
  await lab.pass(DAY - MINUTE);
  assert.deepEqual(cards(), []);
  await lab.pass(MINUTE);
  const [card, ...more] = cards();
  assert.deepEqual(more, []);
  const wall = `l:${TOMORROW}`;
  assert.deepEqual(card, {
    ...{ ...id(made), firingId: `rem:primary/${made.slug}:${wall}`, text: 'Call Ana', dueAt: NINE + DAY },
    ...{ id: card?.id, state: 'open' },
  });
  await lab.pass(3 * DAY, 6 * HOUR);
  assert.equal(cards().length, 1);
  assert.deepEqual([lab.runs(), b.cards('notice'), b.cards('approval')], [[], [], []]);
  assert.equal(lab.stored(made.slug).unread, 1, 'counted, and never held for it');
  assert.deepEqual(lab.stored(made.slug).holds, []);
});

test('remind.late: three days down, a reminder comes once and says when it was due, a daily one comes once', async (t) => {
  const { lab, b, make, cards } = await start(t);
  const once = make();
  const daily = make({ text: 'Stretch', when: { every: 'day', at: '10:00' } });
  assert.equal(
    daily.line,
    'Reminder set: every day at 10:00, where you are. The next is on Monday, 18 January 2027 at 10:00, Berlin time.',
  );
  await b.crash(() => {
    b.clock.set(4 * DAY);
  });
  await lab.pass(MINUTE);
  const come = cards();
  assert.deepEqual(come.map((c) => [c.text, c.late, c.dueAt]).sort(), [
    ['Call Ana', true, NINE + DAY],
    ['Stretch', true, NINE + 3 * DAY + HOUR],
  ]);
  assert.deepEqual(states(lab, once), ['done']);
  assert.deepEqual(states(lab, daily).sort(), ['coalesced', 'coalesced', 'coalesced', 'done']);
});

test('remind.zone: five zones west and back, once for each local day', async (t) => {
  const { lab, b, make, cards } = await start(t);
  make({ text: 'Stretch', when: { every: 'day', at: '10:00' } });
  await lab.pass(2 * HOUR);
  assert.equal(cards().length, 1);
  const zone = (z: string) =>
    b.tx((x) => x.prepare("UPDATE devices SET time_zone = ? WHERE kind = 'phone'").run([z]));
  zone('America/New_York');
  await lab.pass(8 * HOUR, HOUR);
  assert.equal(cards().length, 1, 'that local day had its one');
  zone('Europe/Berlin');
  await lab.pass(16 * HOUR, HOUR);
  assert.equal(cards().length, 2);
  assert.equal(cards()[1]?.dueAt, NINE + DAY + HOUR);
});

test('remind.count: of two that were counted in New York the second comes in Los Angeles too, and no third', async (t) => {
  const { lab, b, make, cards } = await start(t, { zone: 'America/New_York' });
  // It is three in the morning there.
  const made = make({ text: 'Stretch', when: { every: 'FREQ=DAILY;COUNT=2', at: '23:00' } });
  assert.match(made.line, /, until 19 January 2027\./);
  await lab.pass(20 * HOUR, HOUR);
  assert.equal(cards().length, 1);
  b.tx((x) => x.prepare("UPDATE devices SET time_zone = 'America/Los_Angeles' WHERE kind = 'phone'").run());
  await lab.pass(4 * DAY, HOUR);
  assert.deepEqual(
    cards().map((c) => c.dueAt - NINE),
    [20 * HOUR, DAY + 23 * HOUR],
  );
  assert.equal(lab.stored(made.slug).nextDueAt, null);
});

test('remind.count: one that was counted before the change to summer time comes once, where the clocks do not change too', async (t) => {
  const { lab, b, make, cards } = await start(t, { zone: 'America/New_York' });
  const made = make({
    text: 'Stretch',
    when: { every: 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14;BYHOUR=2,3;COUNT=1' },
  });
  // On that day two and three are the same moment in New York.
  assert.equal(made.nextAt, NINE + 55 * DAY - HOUR);
  await lab.pass(54 * DAY, DAY);
  b.tx((x) => x.prepare("UPDATE devices SET time_zone = 'America/Phoenix' WHERE kind = 'phone'").run());
  await lab.pass(3 * DAY, HOUR);
  assert.deepEqual(
    cards().map((c) => c.dueAt - NINE),
    [55 * DAY + HOUR],
  );
  assert.equal(lab.stored(made.slug).nextDueAt, null);
});

test('remind.snooze: each snooze is one new firing, however often it is tapped and whatever is killed', async (t) => {
  const { lab, b, make, act, cards, deviceId } = await start(t);
  const made = make();
  await lab.pass(DAY);
  const [first] = cards();
  const firingId = first?.firingId ?? '';
  act((x, p) => p.snooze(x, id(made), { firingId, until: '1h', deviceId }));
  // The same tap from the other device moves it, and makes no second.
  const answer = act((x, p) => p.snooze(x, id(made), { firingId, until: '10m', deviceId }));
  assert.equal(answer.nextAt, NINE + DAY + 10 * MINUTE);
  assert.equal(cards()[0]?.state, 'resolved');
  await b.crash(() => undefined);
  await lab.pass(10 * MINUTE);
  assert.deepEqual(
    cards().map((c) => c.state),
    ['resolved', 'open'],
  );
  await lab.pass(HOUR);
  assert.equal(cards().length, 2);
  // A snooze of the snooze.
  act((x, p) => p.snooze(x, id(made), { firingId: cards()[1]?.firingId ?? '', until: 'tomorrow', deviceId }));
  await lab.pass(DAY);
  assert.deepEqual(
    cards().map((c) => c.dueAt - NINE),
    [DAY, DAY + 10 * MINUTE, 2 * DAY],
  );
  act((x, p) => p.done(x, id(made), cards()[2]?.firingId, deviceId));
  assert.equal(lab.stored(made.slug).enabled, false);
  assert.throws(() => act((x, p) => p.snooze(x, id(made), { firingId, until: '1h', deviceId })), {
    code: 'conflict',
  });
});

test('remind.done: one that repeats goes on, and a device may answer before it came here', async (t) => {
  const { lab, make, act, cards, deviceId } = await start(t);
  const made = make({ when: { every: 'day', at: '10:00' } });
  const [key, next] = ['l:2027-01-18T10:00', 'l:2027-01-19T10:00'];
  // The phone held this one and showed it while the Mac slept.
  act((x, p) => p.done(x, id(made), `rem:primary/${made.slug}:${key}`, deviceId));
  await lab.pass(2 * HOUR);
  assert.deepEqual([cards(), lab.stored(made.slug).nextKey], [[], next]);
  await lab.pass(DAY);
  const [card] = cards();
  act((x, p) => p.done(x, id(made), card?.firingId, deviceId));
  assert.equal(cards()[0]?.state, 'resolved');
  assert.equal(lab.stored(made.slug).enabled, true);
  // Twice is once.
  act((x, p) => p.done(x, id(made), card?.firingId, deviceId));
  assert.throws(() => act((x, p) => p.done(x, id(made), 'rem:primary/other:t:1', deviceId)), {
    code: 'not_found',
  });
  assert.throws(
    () => act((x, p) => p.done(x, id(made), `rem:primary/${made.slug}:l:2027-03-01T10:00`, deviceId)),
    {
      code: 'not_found',
    },
  );
});

test('remind.edit and remind.undo: every act can be taken back once', async (t) => {
  const { lab, make, act, cards, from, deviceId } = await start(t);
  const undo = (m: ReminderAnswer) => act((x, p) => p.undo(x, id(m), from()));
  const made = make();
  let now = act((x, p) => p.edit(x, id(made), { at: '2027-01-18T12:00' }, from()));
  assert.equal(now.nextAt, NINE + 3 * HOUR);
  now = undo(made);
  assert.equal(now.nextAt, NINE + DAY);
  assert.throws(() => undo(made), { code: 'conflict' });
  act((x, p) => p.edit(x, id(made), { text: 'Call Ben' }, from()));
  act((x, p) => p.remove(x, id(made), deviceId));
  assert.equal(lab.stored(made.slug).enabled, false);
  assert.equal(undo(made).nextAt, NINE + DAY);
  await lab.pass(DAY);
  assert.deepEqual(
    cards().map((c) => c.text),
    ['Call Ben'],
  );
  act((x, p) => p.done(x, id(made), cards()[0]?.firingId, deviceId));
  undo(made);
  await rest();
  assert.deepEqual(
    cards().map((c) => c.state),
    ['resolved', 'open'],
  );
  // An old one gets a new day.
  act((x, p) => p.edit(x, id(made), { at: '2027-01-20T09:00' }, from()));
  assert.equal(cards()[1]?.state, 'resolved');
  await lab.pass(DAY);
  assert.equal(cards().length, 3);
  const other = make({ text: 'Buy milk', when: { at: '2027-01-25T09:00' } });
  undo(other);
  assert.equal(lab.stored(other.slug).enabled, false);
});

test('free.count: the twenty-first that a bot thought of asks, and no wish of the owner counts', async (t) => {
  const { lab, b, make, from, port } = await start(t);
  const bot = { by: 'bot', provenance: 'bot' } as const;
  for (let n = 0; n < 25; n++) make({ text: `Own ${n}` }, { by: 'bot', provenance: 'user' });
  const free = (own: Partial<Asked>): boolean =>
    b.read((r) => {
      const { a } = port().plan(r, {
        bot: 'primary',
        space: 'personal',
        text: 'One more',
        when: { at: TOMORROW },
      });
      return lab.versions.free(r, a, from(own));
    });
  for (let n = 0; n < 20; n++) {
    assert.equal(free(bot), true, String(n));
    const made = make({ text: `Thought ${n}` }, bot);
    if (n === 3) b.tx((x) => port().remove(x, id(made), null));
  }
  assert.equal(free(bot), false);
  assert.equal(free({ by: 'bot', provenance: 'user' }), true);
  await lab.pass(15 * HOUR + MINUTE, HOUR);
  assert.equal(free(bot), true, 'the next day of the owner');
});

test('remind.checks: what is asked before one comes may hold it back or move it', async (t) => {
  const seen: string[] = [];
  let says: 'fire' | 'skip' | { moveTo: number } = { moveTo: NINE + DAY + 2 * HOUR };
  const { lab, make, cards } = await start(t, {
    wire: (h) =>
      h.provide('reminderChecks', {
        before: (_, f) => {
          seen.push(f.firingId);
          return says;
        },
      }),
  });
  const made = make();
  await lab.pass(DAY);
  assert.equal(cards().length, 0);
  says = 'fire';
  await lab.pass(2 * HOUR);
  assert.equal(cards().length, 1);
  assert.deepEqual(new Set(seen), new Set([`rem:primary/${made.slug}:l:${TOMORROW}`]));
  says = 'skip';
  const other = make({ text: 'Not this', when: { at: '2027-01-20T09:00' } });
  await lab.pass(DAY);
  assert.deepEqual([cards().length, states(lab, other)], [1, ['skipped']]);
});

test('remind.refused and remind.sweep', async (t) => {
  const { lab, b, make, port } = await start(t);
  assert.throws(() => make({ text: ' ' }), { code: 'invalid_argument' });
  assert.throws(() => make({ text: 'the password is hunter2!x' }), { code: 'invalid_argument' });
  assert.throws(() => make({ space: 'work-elsewhere' }), { code: 'invalid_argument' });
  const made = make();
  assert.deepEqual(make({ slug: made.slug }), { ...made }, 'the same call again');
  await lab.pass(DAY);
  port().sweep();
  assert.equal(lab.stored(made.slug).enabled, true);
  await lab.pass(31 * DAY, 10 * DAY);
  port().sweep();
  assert.throws(() => lab.stored(made.slug), { code: 'not_found' });
  assert.equal(b.cards('reminder').length, 1);
});

test('remind.restored: one that rests since a restore comes again when the owner moves it, and says until then that it rests', async (t) => {
  const { lab, b, make, act, cards, deviceId, from } = await start(t);
  const [moved, snoozed, left] = [make(), make({ when: { every: 'day', at: '09:00' } }), make()];
  await lab.pass(DAY);
  b.tx((x) => b.port('holds').add(x, 'all', 'restore'));
  const rests = () => act((x, p) => p.list(x, 'primary', ['personal'])).filter((r) => r.held !== undefined);
  assert.equal(rests().length, 3);
  assert.match(rests()[0]?.held ?? '', /restored from a backup/);

  act((x, p) => p.edit(x, id(moved), { at: '2h' }, from()));
  const firingId = cards().find((c) => c.slug === snoozed.slug)?.firingId ?? assert.fail();
  act((x, p) => p.snooze(x, id(snoozed), { firingId, until: '1h', deviceId }));
  assert.deepEqual(
    rests().map((r) => r.slug),
    [left.slug],
  );
  const before = cards().length;
  await lab.pass(3 * HOUR, HOUR);
  assert.deepEqual(
    cards()
      .slice(before)
      .map((c) => c.slug)
      .sort(),
    [moved.slug, snoozed.slug].sort(),
  );
});
