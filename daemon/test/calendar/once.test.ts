import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { DAY, gym, settled, soon, tooLate } from '../support/calendar-stops.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { inTime } from '../support/mcp-start.ts';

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
    // What is there now was perhaps changed by somebody else since, and nobody here could tell.
    assert.equal(x.changes().length, 0, 'there is no button that could take that away');
    assert.match(x.actionOf(c).receipt?.ref['event'] as string, /./);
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
    // Google alone says that it was deleted, so there that can be taken back. At Microsoft it is only not where it was.
    const all = x.changes().map((n) => n.body['text'] as string);
    assert.deepEqual([e.title, e.gone, all.length], ['Doctor', true, p === 'google' ? 1 : 0]);
    assert.ok(all.every((text) => text.includes('Doctor')));
    assert.equal(x.calendars.writes().length, 2);
    await w.end();
  });

  test(`calendar.write_once, what the service refuses has changed nothing: ${p}`, async (t) => {
    const x = await calendarStart(t);
    await x.link(p, sam);
    const open: string[] = [];
    for (const status of [400, 403, 500, 503]) {
      const w = await x.atWork();
      const body = JSON.stringify({ error: { code: status, errors: [{ reason: 'forbidden' }] } });
      const events = p === 'google' ? /\/events$/ : /\/calendars\/[^/]+\/events$/;
      x.calendars.refuse({ status, type: 'application/json', body }, { when: events });
      const c = await soon(x, x.begin(w, 'create', { ...gym, title: `Gym ${status}` }));
      // A "no" is one. A service that broke down over it may have done it, or do it yet.
      const { id, state } = x.actionOf(c);
      assert.equal(state, status < 500 ? 'failed' : 'unconfirmed', `${status} ${textOf(c)}`);
      if (state === 'unconfirmed') open.push(id);
      await w.end();
    }
    await tooLate(x);
    assert.deepEqual(
      open.map((id) => x.action(id).state),
      // Nothing of it is there, and that alone is no proof.
      ['unconfirmed', 'unconfirmed'],
    );
    assert.equal(x.book(sam).entries.length, 0);
  });
}

for (const op of ['create', 'delete'] as const)
  test(`calendar.write_once, one card for a late ${op} and Undo only for a deletion`, async (t) => {
    const x = await calendarStart(t);
    const account = await x.link('google', sam);
    const w = await x.atWork();
    const args = async () => {
      if (op === 'create') return gym;
      x.book(sam).put({ title: 'Gym', start: { ...gym.start, zone: 'Europe/Vienna' } });
      const facts = factsOf(await x.tool(w, 'list', { from: DAY, to: DAY }));
      const [one] = facts['events'] as { id: string; version: string }[];
      assert.ok(one);
      return { account, eventId: one.id, version: one.version };
    };
    const target = await args();
    x.calendars.holdsNext = true;
    const c = await soon(x, x.begin(w, op, target));
    const { id, state } = x.actionOf(c);
    assert.equal(state, 'unconfirmed', textOf(c));
    await w.end();
    x.calendars.release();
    await tooLate(x);
    assert.equal(x.action(id).state, 'confirmed');
    await inTime(x, x.port('effects').reconcile(id));
    assert.equal(x.calendars.writes().length, 1);
    const told = x.cards('notice').filter((card) => {
      const code = card.body['code'];
      return typeof code === 'string' && /^(calendar|outcome)_/.test(code) && card.state === 'open';
    });
    assert.deepEqual(
      told.map((card) => card.body['code']),
      [op === 'delete' ? 'calendar_changed' : 'outcome_done'],
    );
    const notice = told[0]?.body['text'];
    assert.ok(typeof notice === 'string');
    if (op === 'create') {
      assert.match(notice, /^A change to your calendar was done after all\./);
      assert.equal(x.changes().length, 0);
    } else {
      assert.match(notice, /Gym/);
      await x.undo();
    }
    assert.equal(x.book(sam).entries.filter((e) => e.title === 'Gym' && !e.gone).length, 1);
  });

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
// Stopped at every step: `once-google`, `once-microsoft` and `once-dav`, which run at the same time.

test('calendar.write_once, the daemon is stopped at a hundred moments that nobody chose', async (t) => {
  const x = await calendarStart(t);
  mayMake(x, await x.link('google', sam));
  const isWritten = (runId: string): boolean =>
    x.read((r) =>
      r.prepare("SELECT 1 FROM actions WHERE run_id = ? AND state = 'confirmed'").get([runId]),
    ) !== undefined;
  /** One turn of the daemon. It is looked at in each, so that a turn takes as long where it is stopped as where it is measured. */
  const turn = async (runId: string): Promise<boolean> => {
    await new Promise((resolve) => setImmediate(resolve));
    return isWritten(runId);
  };
  // How long one takes that nothing stops, until its receipt is written down. A daemon that has just started reads more, so it
  // is one of those.
  let whole = 0;
  for (let n = 0; n < 2; n += 1) {
    await x.restart();
    x.book(sam).entries.length = 0;
    const w = await x.atWork();
    const made = x.begin(w, 'create', gym);
    whole = 1;
    while (!(await turn(w.run.id)) && whole < 100_000) whole += 1;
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
    // Each is one of its own, with nothing left of the one before.
    x.tx((tx) => {
      tx.prepare("UPDATE actions SET state = 'failed' WHERE state = 'unconfirmed'").run([]);
      tx.prepare("UPDATE actions SET target = json_remove(target, '$.mark')").run([]);
    });
    // Twice as far as one took: the machine is not equally fast at all times, and some are to be stopped afterwards.
    const turns = upTo(2 * whole + 1);
    const w = await x.atWork();
    void x.begin(w, 'create', gym).catch(() => undefined);
    for (let m = 0; m < turns; m += 1) await turn(w.run.id);
    await x.restart();
    await settled(x, `a stop after ${turns} turns (${n})`);
    const name = `after ${turns} turns (${n})`;
    assert.ok(count(x) <= 1, `${count(x)} events ${name}`);
    made.push(count(x));
    const row = x.read((r) =>
      r.prepare('SELECT state, receipt FROM actions WHERE run_id = ?').get([w.run.id]),
    );
    // What is there is known to be there, and of what is not nothing else is said.
    assert.equal(row?.['state'] === 'confirmed', count(x) === 1, `${String(row?.['state'])} ${name}`);
    assert.equal((row?.['receipt'] ?? null) !== null, count(x) === 1, `the receipt ${name}`);
  }
  // Some were stopped before the service heard of it, and some after.
  assert.deepEqual([...new Set(made)].sort(), [0, 1], made.join(''));
});
