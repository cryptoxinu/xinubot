import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { inTime } from '../support/mcp-start.ts';

const DAY = '2027-01-19';
const gym = { title: 'Gym', start: { at: `${DAY}T18:00` } };
const count = (x: CalendarTest): number => x.book(sam).entries.filter((e) => e.title === 'Gym').length;

for (const p of ['google', 'microsoft'] as const) {
  test(`calendar.write_once, an answer that is lost is looked up, and nothing is done twice: ${p}`, async (t) => {
    const x = await calendarStart(t);
    await x.link(p, sam);
    const w = await x.atWork();
    x.calendars.losesNext = true;
    const c = await x.tool(w, 'create', gym);
    assert.equal(count(x), 1, textOf(c));
    assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    assert.equal(x.changes().length, 1, 'the button is there all the same');
    await x.undo();
    assert.equal(x.book(sam).entries[0]?.gone, true);
    await w.end();
  });

  test(`calendar.write_once, a change and a deletion whose answer is lost: ${p}`, async (t) => {
    const x = await calendarStart(t);
    const account = await x.link(p, sam);
    const e = x.book(sam).put({ title: 'Dentist', start: { at: `${DAY}T10:00`, zone: 'Europe/Vienna' } });
    const w = await x.atWork();
    for (const [op, more] of [
      ['update', { changes: { title: 'Doctor' } }],
      ['delete', {}],
    ] as const) {
      const facts = factsOf(await x.tool(w, 'list', { from: DAY, to: DAY }));
      const [one] = facts['events'] as { id: string; version: string }[];
      x.calendars.losesNext = true;
      const c = await x.tool(w, op, {
        ...{ account, eventId: one?.id ?? '', version: one?.version ?? '', ...more },
      });
      assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    }
    assert.deepEqual([e.title, e.gone, x.changes().length], ['Doctor', true, 2]);
    assert.equal(x.calendars.writes().length, 2);
    await w.end();
  });

  test(`calendar.write_once, what the service refuses has changed nothing: ${p}`, async (t) => {
    const x = await calendarStart(t);
    await x.link(p, sam);
    const w = await x.atWork();
    for (const status of [400, 403, 500, 503]) {
      const body = JSON.stringify({ error: { code: status, errors: [{ reason: 'forbidden' }] } });
      const events = p === 'google' ? /\/events$/ : /\/calendars\/[^/]+\/events$/;
      x.calendars.refuse({ status, type: 'application/json', body }, { when: events });
      const c = await x.tool(w, 'create', { ...gym, title: `Gym ${status}` });
      assert.equal(x.actionOf(c).state, 'failed', `${status} ${textOf(c)}`);
    }
    assert.equal(x.book(sam).entries.length, 0);
    await w.end();
  });
}

/** More events are made here in a day than go without a yes, so the owner has allowed them. */
const mayMake = (x: CalendarTest, account: string): void => {
  x.grant({
    ...{ tool: 'calendar', operation: 'create' },
    subject: {
      ...{ kind: 'calendar', account, calendar: sam.email, name: 'Personal' },
      ...{ audience: 'only_owner', readers: [] },
    },
  });
};
/** Every step at which the daemon can stop while it writes: before and after each request, and at each point of the engine. */
test('calendar.write_once, the daemon is stopped at every step, and there is one event at the most', async (t) => {
  const x = await calendarStart(t);
  mayMake(x, await x.link('google', sam));
  // The steps of a run that nothing stops.
  const steps: string[] = [];
  let isOn = true;
  const note = (step: string): void => void (isOn && steps.push(step));
  x.calendars.before = (one) => Promise.resolve(note(`before ${one.method}`));
  x.calendars.after = (one) => Promise.resolve(note(`after ${one.method}`));
  watchFaults((point) => note(point));
  const first = await x.atWork();
  assert.equal(factsOf(await x.tool(first, 'create', gym))['done'], 'create');
  isOn = false;
  await first.end();
  assert.ok(steps.includes('after POST') && steps.includes('after_dispatch_commit'), steps.join(', '));

  for (let stop = 0; stop < steps.length; stop += 1) {
    x.book(sam).entries.length = 0;
    let n = 0;
    const over = Promise.withResolvers<undefined>();
    // Whoever comes here waits for good: nothing of the old process goes on.
    const meet = (): Promise<void> => {
      if (n++ < stop) return Promise.resolve();
      over.resolve(undefined);
      return new Promise(() => undefined);
    };
    x.calendars.before = x.calendars.after = meet;
    watchFaults(meet);
    const w = await x.atWork();
    const call = x.begin(w, 'create', gym).catch(() => undefined);
    await inTime(x, Promise.race([over.promise, call]));
    watchFaults(null);
    x.calendars.before = x.calendars.after = () => Promise.resolve();
    await x.restart();
    await settled(x, `a stop at ${steps[stop] ?? ''}`);
  }
});

/** The daemon has looked up what the last one left: one event at the most, and no action that hangs. */
async function settled(x: CalendarTest, after: string): Promise<void> {
  for (let m = 0; m < 20; m += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await x.clock.advance(1000);
  }
  assert.ok(count(x) <= 1, `${count(x)} events after ${after}`);
  const hangs = x.read((r) => r.prepare("SELECT id FROM actions WHERE state = 'dispatched'").all());
  assert.deepEqual(hangs, [], `an action hangs after ${after}`);
}

test('calendar.write_once, the daemon is stopped at a hundred moments that nobody chose', async (t) => {
  const x = await calendarStart(t);
  mayMake(x, await x.link('google', sam));
  // The same moments each time, so that a red test can be looked at again.
  let seed = 20270115;
  const upTo = (most: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % most;
  };
  const made: number[] = [];
  for (let n = 0; n < 100; n += 1) {
    x.book(sam).entries.length = 0;
    const turns = upTo(60);
    const w = await x.atWork();
    void x.begin(w, 'create', gym).catch(() => undefined);
    for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    await x.restart();
    await settled(x, `a stop after ${turns} turns (${n})`);
    made.push(count(x));
  }
  // Some were stopped before the service heard of it, and some after.
  assert.deepEqual([...new Set(made)].sort(), [0, 1], made.join(''));
});
