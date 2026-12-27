import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { LATE_MS } from '../../src/tools/calendar/change.ts';
import type { Called } from '../../src/tools/types.ts';
import { type CalendarTest, calendarStart, factsOf, textOf } from './calendar-start.ts';
import { VIENNA, davStart } from './dav-start.ts';
import type { AtWork } from './engine-start.ts';
import { sam } from './fake-auth/profiles.ts';

// The daemon is stopped at each step of a change, and the next one finds out what became of it.

export const DAY = '2027-01-19';
export const gym = { title: 'Gym', start: { at: `${DAY}T18:00` } };
const DANA = 'dana@firm.example';

/** What is done, how it was before, and what the service writes to other people about it. */
export interface Act {
  op: 'create' | 'update' | 'delete' | 'respond';
  /** What is there before, for each stop anew. */
  there?: 'own' | 'meeting' | 'invitation';
  args?: JsonObject;
  /** Who has to hear of it, and how: each once when it is done, and nobody when it is not. */
  tells: string[];
}
export const ACTS: Record<string, Act> = {
  'an event': { op: 'create', args: gym, tells: [] },
  'an invitation': { op: 'create', args: { ...gym, attendees: [DANA] }, tells: [`invited ${DANA}`] },
  'a change': { op: 'update', there: 'own', args: { changes: { title: 'Run' } }, tells: [] },
  'a change of a meeting': {
    ...{ op: 'update', there: 'meeting', args: { changes: { title: 'Run' } } },
    tells: [`changed ${DANA}`],
  },
  'a deletion': { op: 'delete', there: 'own', tells: [] },
  'a cancellation': { op: 'delete', there: 'meeting', tells: [`called off ${DANA}`] },
  'an answer': {
    op: 'respond',
    there: 'invitation',
    args: { response: 'declined' },
    tells: [`answered ${DANA}`],
  },
};

/** One request to a service. `status` is 0 for one that it never got to. */
interface Sent {
  method: string;
  status: number;
}
/** A service as these tests need it. */
export interface Service {
  account: string;
  /** The owner is asked here about what is their own as well. */
  asks?: boolean;
  empty: () => void;
  put: (kind: NonNullable<Act['there']>) => void;
  /** Everything that asked for a change. */
  sent: () => Sent[];
  /** Whom it wrote to. */
  told: () => string[];
  /** The next change is made, and its answer never comes. */
  loses: () => void;
  meet: (fn: ((step: string) => Promise<void>) | null) => void;
}
export interface Stops {
  x: CalendarTest;
  of: Service;
}

export async function stopsAt(t: TestContext, p: 'google' | 'microsoft'): Promise<Stops> {
  const x = await calendarStart(t);
  const account = await x.link(p, sam);
  const book = x.book(sam);
  const start = { at: `${DAY}T10:00`, zone: 'Europe/Vienna' };
  const kinds = {
    own: {},
    meeting: { guests: [{ address: DANA, answer: 'accepted' as const }] },
    invitation: { by: DANA, guests: [{ address: sam.email, answer: 'none' as const }] },
  };
  const of: Service = {
    account,
    empty: () => (book.entries.length = book.mails.length = 0),
    put: (kind) => void book.put({ title: 'Lunch', start, ...kinds[kind] }),
    sent: () => x.calendars.writes(),
    told: () => book.mails.map((m) => `${m.what} ${m.to}`),
    loses: () => (x.calendars.losesNext = true),
    meet(fn) {
      const at = (when: string) => (one: { method: string }) =>
        fn === null ? Promise.resolve() : fn(`${when} ${one.method}`);
      [x.calendars.before, x.calendars.after] = [at('before'), at('after')];
      watchFaults(fn);
    },
  };
  return { x, of };
}
/** The acts that a server of CalDAV takes from here: nobody is invited or answered from such a one (rule 34). */
export const OWN_ACTS = Object.entries(ACTS).filter(
  ([, a]) => a.tells.length === 0 && (a.there ?? 'own') === 'own',
);
export async function stopsAtDav(t: TestContext, act: Act): Promise<Stops> {
  const { x, dav, home, connect } = await davStart(t);
  const of: Service = {
    account: await connect(),
    // Nothing brings it back there.
    asks: act.op === 'delete',
    empty() {
      home.files.clear();
      home.version += 1;
    },
    put: () => dav.put(home, 'lunch.ics', [`${VIENNA}20270119T100000`, 'DURATION:PT1H', 'SUMMARY:Lunch']),
    sent: () => dav.writes(),
    told: () => [],
    loses: () => (dav.losesNext = true),
    meet(fn) {
      const at = (when: string) => (one: { method: string }) =>
        fn === null ? Promise.resolve() : fn(`${when} ${one.method}`);
      [dav.before, dav.after] = [at('before'), at('after')];
      watchFaults(fn);
    },
  };
  return { x, of };
}

/** Time goes on by so much, and whatever has begun by then comes to its end. */
export async function pass(x: Pick<CalendarTest, 'clock'>, ms: number, steps = 20): Promise<void> {
  for (let m = 0; m < steps; m += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await x.clock.advance(Math.ceil(ms / steps));
  }
}
/** As `inTime`, for what waits for half a minute. */
export async function soon<T>(x: Pick<CalendarTest, 'clock'>, call: Promise<T>): Promise<T> {
  let isOver = false;
  const mark = (): void => void (isOver = true);
  call.then(mark, mark);
  while (!isOver) await pass(x, 1000, 2);
  return call;
}
/** So much later that the owner is told that it still cannot be confirmed. */
export async function tooLate(x: Pick<CalendarTest, 'clock'>): Promise<void> {
  await pass(x, LATE_MS + 1000, 40);
  await pass(x, 5000);
}
/** The daemon has looked up what the last one left, and no action hangs. */
export async function settled(x: CalendarTest, after: string): Promise<void> {
  await pass(x, 20_000);
  const hangs = x.read((r) => r.prepare("SELECT id FROM actions WHERE state = 'dispatched'").all());
  assert.deepEqual(hangs, [], `an action hangs after ${after}`);
}

/**
 * Stops the daemon at every step, from the owner's yes on where one is needed: before and after each request, and at each
 * point of the engine. What was tried, what the service did, whom it told and what the daemon has written down of it are
 * held against each other apart, for one that is done once and told twice, or to nobody, is a fault as well.
 *
 * `lost`: the answer to the change never comes, so the stops are those while its outcome is looked up.
 */
export async function stopEverywhere({ x, of }: Stops, act: Act, { lost = false } = {}): Promise<void> {
  // Each stop is one of its own: what the one before has left open is over, and its number is not that of the next.
  const forget = (): void =>
    x.tx((t) => {
      t.prepare("UPDATE actions SET state = 'failed' WHERE state = 'unconfirmed'").run([]);
      t.prepare("UPDATE actions SET target = json_remove(target, '$.mark') WHERE tool = 'calendar'").run([]);
    });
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
  const isDone = (s: Sent): boolean => s.status >= 200 && s.status < 300;

  // The steps of one that nothing stops, by a daemon that knows as little as those that come after it.
  await x.restart();
  const steps: string[] = [];
  const first = await ready();
  of.meet((step) => Promise.resolve(void steps.push(step)));
  if (lost) of.loses();
  const c = await soon(x, first.go());
  of.meet(null);
  assert.equal(x.action(first.id()).state, 'confirmed', textOf(c));
  assert.deepEqual(of.told(), act.tells, 'one that nothing stops');
  await first.w.end();
  forget();
  const write = steps.findIndex((s) => /^after (?:POST|PATCH|PUT|DELETE)$/.test(s));
  assert.ok(write >= 0 && steps.includes('after_dispatch_commit'), steps.join(', '));
  if (lost)
    assert.ok(steps.indexOf('after GET', write) > write || steps.includes('after REPORT'), steps.join());
  else assert.ok(steps.indexOf('before_receipt_commit') > write, steps.join());

  const seen = new Set<string>();
  for (let stop = lost ? write : 0; stop < steps.length; stop += 1) {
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
    if (lost) of.loses();
    const met = await soon(x, Promise.race([over.promise, go().then(() => null)]));
    const name = `a stop at ${stop}, ${steps[stop] ?? ''}`;
    assert.equal(met, steps[stop], `${name} was never reached`);
    of.meet(null);
    await x.restart();
    await settled(x, name);

    // Stopped so early, there may be nothing yet that was wanted.
    const action = (): ReturnType<CalendarTest['action']> | null => (id() === 'null' ? null : x.action(id()));
    const known = (): { done: number; told: string[]; state: string; receipt: boolean } => ({
      done: of.sent().slice(from).filter(isDone).length,
      told: of.told(),
      state: action()?.state ?? 'none',
      receipt: action()?.receipt !== undefined,
    });
    const now = known();
    if (stop >= write) assert.equal(now.done, 1, `${name}: it was done by then`);
    if (now.done > 0)
      assert.deepEqual(now, { done: 1, told: act.tells, state: 'confirmed', receipt: true }, name);
    else {
      // Whether it still comes is known only later, and then it is said and not tried again.
      assert.notEqual(now.state, 'failed', name);
      if (now.state === 'unconfirmed') await tooLate(x);
      const { state, ...rest } = known();
      assert.deepEqual(rest, { done: 0, told: [], receipt: false }, name);
      assert.ok(
        now.state === 'unconfirmed' ? state === 'unconfirmed' : state !== 'confirmed',
        `${name}: ${state}`,
      );
    }
    seen.add(now.state);
    forget();
  }
  assert.ok(seen.has('confirmed') && (lost || seen.has('unconfirmed')), [...seen].join());
}
