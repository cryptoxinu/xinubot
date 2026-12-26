import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import type { Called } from '../../src/tools/types.ts';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import type { AtWork } from '../support/engine-start.ts';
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
/** What is done, how it was before, and what the service writes to other people about it. */
interface Act {
  op: 'create' | 'update' | 'delete' | 'respond';
  /** What is there before, for each stop anew. */
  there?: 'own' | 'meeting' | 'invitation';
  args?: JsonObject;
}
const DANA = 'dana@firm.example';
const ACTS: Record<string, Act> = {
  'an event': { op: 'create', args: gym },
  'an invitation': { op: 'create', args: { ...gym, attendees: [DANA] } },
  'a change': { op: 'update', there: 'own', args: { changes: { title: 'Run' } } },
  'a change of a meeting': { op: 'update', there: 'meeting', args: { changes: { title: 'Run' } } },
  'a deletion': { op: 'delete', there: 'own' },
  'a cancellation': { op: 'delete', there: 'meeting' },
  'an answer': { op: 'respond', there: 'invitation', args: { response: 'declined' } },
};
/** One request to a service. `status` is 0 for one that it never got to. */
interface Sent {
  method: string;
  status: number;
}
/** A service as this test needs it. */
interface Service {
  account: string;
  /** The owner is asked here about what is their own as well. */
  asks?: boolean;
  empty: () => void;
  put: (kind: NonNullable<Act['there']>) => void;
  /** Everything that asked for a change. */
  sent: () => Sent[];
  /** Whom it wrote to. */
  told: () => string[];
  meet: (fn: ((step: string) => Promise<void>) | null) => void;
}

/**
 * Stops the daemon at every step, from the owner's yes on where one is needed: before and after each request, and at each point of the engine.
 * What was tried, what the service did and whom it told are counted apart, for one that is done once and told twice is a
 * fault as well.
 */
async function stopEverywhere(x: CalendarTest, of: Service, act: Act): Promise<void> {
  const ready = async (): Promise<{ w: AtWork; go: () => Promise<Called>; id: () => string }> => {
    of.empty();
    if (act.there !== undefined) of.put(act.there);
    // What was done before counts for another day, or the twenty of this one are soon over.
    x.tx((t) => t.prepare('UPDATE actions SET dispatched_at = dispatched_at - 172800000').run([]));
    const w = await x.atWork();
    const args: JsonObject = { account: of.account, ...act.args };
    if (act.there !== undefined) {
      const [e] = factsOf(await x.tool(w, 'list', { from: DAY, to: DAY }))['events'] as JsonObject[];
      args['eventId'] = e?.['id'] as string;
      if (act.op !== 'respond') args['version'] = e?.['version'] as string;
    }
    const id = (): string =>
      x.read((r) =>
        String(r.prepare('SELECT max(id) AS id FROM actions WHERE run_id = ?').get([w.run.id])?.['id']),
      );
    // Nobody is asked about the owner's own events, so the first step is one of the call itself.
    const isOwn = (act.there ?? 'own') === 'own' && act.args?.['attendees'] === undefined;
    if (isOwn && of.asks !== true) return { w, go: () => x.begin(w, act.op, args), id };
    const c = await x.tool(w, act.op, args);
    assert.equal(c.wait?.needs, 'approval', textOf(c));
    x.decide(id(), 'once');
    return { w, go: () => x.beginOn(w, c, 'decision'), id };
  };
  const changes = (from: number): Sent[] => of.sent().slice(from);
  const isDone = (s: Sent): boolean => s.status >= 200 && s.status < 300;

  // The steps of one that nothing stops, by a daemon that knows as little as those that come after it.
  await x.restart();
  const steps: string[] = [];
  const first = await ready();
  of.meet((step) => Promise.resolve(void steps.push(step)));
  const c = await inTime(x, first.go());
  of.meet(null);
  assert.equal(x.action(first.id()).state, 'confirmed', textOf(c));
  await first.w.end();
  const write = steps.findIndex((s) => /^after (?:POST|PATCH|PUT|DELETE)$/.test(s));
  assert.ok(write >= 0 && steps.includes('after_dispatch_commit'), steps.join(', '));
  assert.ok(new Set(of.told()).size === of.told().length, of.told().join());

  const states = new Set<string>();
  for (let stop = 0; stop < steps.length; stop += 1) {
    await x.restart();
    const { go, id } = await ready();
    const from = of.sent().length;
    const over = Promise.withResolvers<string>();
    let n = 0;
    // Whoever comes here waits for good: nothing of the old process goes on.
    of.meet((step) => {
      if (n++ < stop) return Promise.resolve();
      over.resolve(step);
      return new Promise(() => undefined);
    });
    const met = await inTime(x, Promise.race([over.promise, go().then(() => null)]));
    const name = `a stop at ${stop}, ${steps[stop] ?? ''}`;
    assert.equal(met, steps[stop], `${name} was never reached`);
    of.meet(null);
    await x.restart();
    await settled(x, name);

    const [sent, told] = [changes(from), of.told()];
    // Stopped so early, there may be nothing yet that was wanted.
    const state = id() === 'null' ? 'none' : x.action(id()).state;
    states.add(state);
    assert.ok(sent.filter(isDone).length <= 1, `${name}: done ${sent.filter(isDone).length} times`);
    assert.equal(new Set(told).size, told.length, `${name}: told twice, ${told.join()}`);
    // Whatever was done is never said to have failed, and what was not is never said to be done.
    if (sent.some(isDone)) assert.notEqual(state, 'failed', name);
    else assert.notEqual(state, 'confirmed', name);
    if (stop >= write) assert.equal(sent.filter(isDone).length, 1, `${name}: it was done by then`);
  }
  assert.ok(states.has('confirmed') && states.size > 1, [...states].join());
}

for (const p of ['google', 'microsoft'] as const)
  for (const [name, act] of Object.entries(ACTS))
    test(`calendar.write_once, stopped at every step, ${name} happens once at the most: ${p}`, async (t) => {
      const x = await calendarStart(t);
      const account = await x.link(p, sam);
      const book = x.book(sam);
      const start = { at: `${DAY}T10:00`, zone: 'Europe/Vienna' };
      const kinds = {
        own: {},
        meeting: { guests: [{ address: DANA, answer: 'accepted' as const }] },
        invitation: { by: DANA, guests: [{ address: sam.email, answer: 'none' as const }] },
      };
      await stopEverywhere(
        x,
        {
          account,
          empty: () => (book.entries.length = book.mails.length = 0),
          put: (kind) => void book.put({ title: 'Lunch', start, ...kinds[kind] }),
          sent: () => x.calendars.writes(),
          told: () => book.mails.map((m) => `${m.what} ${m.to}`),
          meet(fn) {
            const at = (when: string) => (one: { method: string }) =>
              fn === null ? Promise.resolve() : fn(`${when} ${one.method}`);
            [x.calendars.before, x.calendars.after] = [at('before'), at('after')];
            watchFaults(fn);
          },
        },
        act,
      );
    });

for (const [name, act] of Object.entries(ACTS).filter(([, a]) => (a.there ?? 'own') === 'own'))
  // Nobody is invited from such a server (rule 34).
  if (name !== 'an invitation')
    test(`calendar.write_once, stopped at every step, ${name} happens once at the most: dav`, async (t) => {
      const { x, dav, home, connect } = await davStart(t);
      const account = await connect();
      await stopEverywhere(
        x,
        {
          account,
          // Nothing brings it back there.
          asks: act.op === 'delete',
          empty() {
            home.files.clear();
            home.version += 1;
          },
          put: () =>
            dav.put(home, 'lunch.ics', [`${VIENNA}20270119T100000`, 'DURATION:PT1H', 'SUMMARY:Lunch']),
          sent: () => dav.writes(),
          told: () => [],
          meet(fn) {
            const at = (when: string) => (one: { method: string }) =>
              fn === null ? Promise.resolve() : fn(`${when} ${one.method}`);
            [dav.before, dav.after] = [at('before'), at('after')];
            watchFaults(fn);
          },
        },
        act,
      );
    });

/** The daemon has looked up what the last one left, and no action hangs. */
async function settled(x: CalendarTest, after: string): Promise<void> {
  for (let m = 0; m < 20; m += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await x.clock.advance(1000);
  }
  const hangs = x.read((r) => r.prepare("SELECT id FROM actions WHERE state = 'dispatched'").all());
  assert.deepEqual(hangs, [], `an action hangs after ${after}`);
}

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
