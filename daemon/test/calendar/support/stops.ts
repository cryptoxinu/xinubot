import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../../src/engine/fault.ts';
import type { Called } from '../../../src/tools/types.ts';
import { type CalendarTest, calendarStart, factsOf, textOf } from '../../support/calendar-start.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import { inTime } from '../../support/mcp-start.ts';

export const DAY = '2027-01-19';
export const gym = { title: 'Gym', start: { at: `${DAY}T18:00` } };

/** What is done, how it was before, and what the service writes to other people about it. */
interface Act {
  op: 'create' | 'update' | 'delete' | 'respond';
  /** What is there before, for each stop anew. */
  there?: 'own' | 'meeting' | 'invitation';
  args?: JsonObject;
}
const DANA = 'dana@firm.example';
export const ACTS: Record<string, Act> = {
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
export async function stopEverywhere(x: CalendarTest, of: Service, act: Act): Promise<void> {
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

/** Every act at one of these two services, stopped at every step. Each has a file of its own, so that both run at the same time. */
export function stoppedAt(p: 'google' | 'microsoft'): void {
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
}

/** The daemon has looked up what the last one left, and no action hangs. */
export async function settled(x: CalendarTest, after: string): Promise<void> {
  for (let m = 0; m < 20; m += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await x.clock.advance(1000);
  }
  const hangs = x.read((r) => r.prepare("SELECT id FROM actions WHERE state = 'dispatched'").all());
  assert.deepEqual(hangs, [], `an action hangs after ${after}`);
}
