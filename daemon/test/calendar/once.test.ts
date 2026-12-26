import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { inTime } from '../support/mcp-start.ts';
import { DAY, gym, settled } from './support/stops.ts';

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
test('calendar.write_once, the daemon is stopped at a hundred moments that nobody chose', async (t) => {
  const x = await calendarStart(t);
  mayMake(x, await x.link('google', sam));
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  // How long one takes that nothing stops. A daemon that has just started reads more, so it is one of those.
  let whole = 0;
  for (let n = 0; n < 2; n += 1) {
    await x.restart();
    x.book(sam).entries.length = 0;
    const w = await x.atWork();
    const made = x.begin(w, 'create', gym);
    for (whole = 0; count(x) === 0 && whole < 100_000; whole += 1) await turn();
    assert.equal(count(x), 1, 'one that nothing stops is made');
    await inTime(x, made);
  }
  let seed = 20270115;
  const upTo = (most: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % most;
  };
  const made: number[] = [];
  for (let n = 0; n < 100; n += 1) {
    x.book(sam).entries.length = 0;
    // As often before the service has heard of it as after.
    const turns = upTo(2 * whole);
    const w = await x.atWork();
    void x.begin(w, 'create', gym).catch(() => undefined);
    for (let m = 0; m < turns; m += 1) await turn();
    await x.restart();
    await settled(x, `a stop after ${turns} turns (${n})`);
    assert.ok(count(x) <= 1, `${count(x)} events after ${turns} turns (${n})`);
    made.push(count(x));
  }
  // Some were stopped before the service heard of it, and some after.
  assert.deepEqual([...new Set(made)].sort(), [0, 1], made.join(''));
});
