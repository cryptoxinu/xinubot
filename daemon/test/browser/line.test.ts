import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Keeps, Line, type Want } from '../../src/browser/line.ts';
import { XinuError } from '../../src/errors.ts';
import type { Clock } from '../../src/ports.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';

const MINUTE = 60_000;

/** A line with tabs that nobody opens for real. */
function lab<C extends Clock = FakeClock>(o: { tabs?: number; clock?: C } = {}) {
  const clock = o.clock ?? (new FakeClock() as unknown as C);
  const s = { tabs: o.tabs ?? 3, keeps: null as Keeps | null };
  const places = new Map<string, number | null>();
  const lost: string[] = [];
  const line = new Line({
    ...{ clock, tabs: () => s.tabs, keeps: () => s.keeps },
    onTurn: (w) => void lost.push(...w.map((x) => x.id)),
    onPlace: (id, place) => void places.set(id, place),
  });
  let n = 0;
  const order: string[] = [];
  const ask = (runId: string, more: Partial<Want> & { wait?: boolean; signal?: AbortSignal } = {}) => {
    const { wait = true, signal = new AbortController().signal, ...w } = more;
    const id = `${runId}${++n}`;
    const done = line.enter({ id, runId, chrome: 'work', account: null, ...w }, { wait, signal });
    const got = { id, code: null as string | null, done };
    done.then(
      () => void order.push(id),
      (e: unknown) => (got.code = e instanceof XinuError ? e.code : 'other'),
    );
    return got;
  };
  return { clock, s, line, places, lost, ask, order };
}
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('line.fair: runs are served in turn, each place is told, and whoever waits too long hears why', async () => {
  const x = lab();
  const a = [1, 2, 3, 4].map(() => x.ask('a'));
  const b = [1, 2].map(() => x.ask('b'));
  await settle();
  // Nobody else had asked when the first three came.
  assert.deepEqual(x.order, ['a1', 'a2', 'a3']);
  assert.deepEqual([x.places.get('b5'), x.places.get('a4'), x.places.get('b6')], [1, 2, 3]);
  assert.deepEqual(x.line.of('b'), { place: 1, since: x.clock.now() });
  for (const id of ['a1', 'a2', 'a3']) {
    x.line.leave(id);
    await settle();
  }
  assert.deepEqual(x.order.slice(3), ['b5', 'a4', 'b6']);
  assert.equal(x.places.get('b6'), null);
  assert.equal(x.line.of('b'), null);
  assert.ok([...a, ...b].every((g) => g.code === null));

  // While somebody else waits, a run holds two.
  const y = lab();
  y.ask('a');
  y.ask('a');
  const third = y.ask('b', { chrome: 'work' });
  y.ask('b');
  y.ask('a');
  await settle();
  assert.deepEqual(y.order, ['a1', 'a2', 'b3']);
  y.line.leave('b3');
  await settle();
  assert.deepEqual(y.order.at(-1), 'b4', 'a third tab for one run comes last');
  assert.equal(third.code, null);

  const now = y.ask('c', { wait: false });
  await assert.rejects(now.done, codeIs('lease_limit'));
  const late = y.ask('c');
  await y.clock.advance(15 * MINUTE);
  await assert.rejects(
    late.done,
    (e: unknown) => e instanceof XinuError && e.code === 'lease_limit' && e.details?.['reason'] === 'busy',
  );
  const stop = new AbortController();
  const cut = y.ask('d', { signal: stop.signal });
  stop.abort();
  await assert.rejects(cut.done, codeIs('tool_failed'));
});

test('line.accounts: one run at a time acts in the session of an account', async () => {
  const x = lab();
  x.ask('a', { account: 'acc_1' });
  x.ask('a', { account: 'acc_1' });
  x.ask('b', { account: 'acc_1' });
  x.ask('b', { account: 'acc_2' });
  await settle();
  assert.deepEqual(x.order, ['a1', 'a2', 'b4']);
  x.line.leave('a1');
  await settle();
  assert.equal(x.order.length, 3);
  x.line.leave('a2');
  await settle();
  assert.deepEqual(x.order.at(-1), 'b3');
});

test('line.accounts: the other Chrome gets its turn, and never from under an act, a challenge or the owner', async () => {
  const x = lab();
  x.ask('a');
  const other = x.ask('b', { chrome: 'personal' });
  await x.clock.advance(20_000);
  assert.deepEqual([x.order, x.line.open], [['a1'], 'work']);
  // Used again and again, it stays open until the five minutes are over. Then nobody new comes into it either.
  for (let i = 0; i < 13; i++) {
    await x.line.during('a1', () => Promise.resolve());
    await x.clock.advance(20_000);
  }
  assert.equal(x.line.open, 'work');
  const act = Promise.withResolvers<void>();
  const acting = x.line.during('a1', () => act.promise);
  await x.clock.advance(MINUTE);
  const newer = x.ask('a');
  await settle();
  assert.deepEqual([x.lost, newer.code, x.order], [[], null, ['a1']]);
  act.resolve();
  await acting;
  await settle();
  assert.deepEqual([x.lost, x.line.open, x.order], [['a1'], 'personal', ['a1', other.id]]);

  // A quiet browser goes sooner; one that the owner needs does not go at all.
  const y = lab();
  y.ask('a');
  y.ask('b', { chrome: 'work/acc_2', account: 'acc_2' });
  y.s.keeps = 'challenge';
  await y.clock.advance(14 * MINUTE);
  assert.deepEqual(y.order, ['a1']);
  y.s.keeps = null;
  await y.clock.advance(10_000);
  assert.deepEqual([y.lost, y.order], [['a1'], ['a1', 'b2']]);
  await y.clock.advance(1000);
  const quiet = y.ask('c', { chrome: 'personal' });
  await y.clock.advance(40_000);
  assert.deepEqual([quiet.code, y.line.open], [null, 'personal']);
});

test('line.beside_account: while an account waits for the owner, pages without one open beside it and outlive it', async () => {
  const x = lab();
  x.ask('a', { chrome: 'work/acc_1', account: 'acc_1' });
  x.s.keeps = 'challenge';
  const page = x.ask('a');
  const [elsewhere, other] = [
    x.ask('b', { chrome: 'personal' }),
    x.ask('b', { chrome: 'work/acc_2', account: 'acc_2' }),
  ];
  await settle();
  assert.deepEqual([x.order, x.line.open], [['a1', page.id], 'work/acc_1']);
  assert.deepEqual([elsewhere.code, other.code], [null, null], 'another space and another account wait');

  // The account is removed: its folder goes, and the page beside it is one of the space.
  x.line.leave('a1');
  x.line.vacate('work/acc_1');
  assert.deepEqual([x.line.holds(page.id), x.line.open], [true, 'work']);
});

/** A line waits for nothing but time, so this one lets only promises settle: a thousand days in a second. */
class QuickClock implements Clock {
  #now = 1_800_000_000_000;
  #timers = new Set<{ at: number; fn: () => void }>();
  now(): number {
    return this.#now;
  }
  elapsed(): number {
    return this.#now;
  }
  setTimer(ms: number, fn: () => void): { cancel(): void } {
    const timer = { at: this.#now + ms, fn };
    this.#timers.add(timer);
    return { cancel: () => void this.#timers.delete(timer) };
  }
  async advance(ms: number): Promise<void> {
    const end = this.#now + ms;
    for (;;) {
      const [next] = [...this.#timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at);
      if (next === undefined) break;
      this.#timers.delete(next);
      this.#now = next.at;
      next.fn();
    }
    this.#now = end;
    await Promise.resolve();
  }
}

/** The same numbers each time. */
function numbers(seed: number): (below: number) => number {
  let s = seed;
  return (below) => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return (s >>> 8) % below;
  };
}

test('line.fair, governor.caps_property: a thousand random days starve nobody and never go over a limit', async () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const pick = numbers(seed);
    const x = lab({ tabs: 1 + pick(3), clock: new QuickClock() });
    const runs = ['a', 'b', 'c', 'd', 'e'].slice(0, 2 + pick(4));
    const all: ReturnType<typeof x.ask>[] = [];
    const check = (): void => {
      const { held } = x.line;
      assert.ok(held.length <= x.s.tabs, `seed ${seed}`);
      assert.ok(new Set(held.map((h) => h.chrome)).size <= 1, `seed ${seed}`);
      for (const r of runs) assert.ok(x.line.ofRun(r).length <= 3, `seed ${seed}`);
      const accounts = held.filter((h) => h.account !== null);
      for (const h of accounts)
        assert.ok(
          accounts.every((o) => o.account !== h.account || o.runId === h.runId),
          `seed ${seed}`,
        );
    };
    for (let i = 0; i < 24; i++) {
      const [run = 'a', what] = [runs[pick(runs.length)], pick(5)];
      if (what < 3) {
        const chrome = pick(4) === 0 ? 'personal' : 'work';
        const account = pick(5) === 0 ? `acc_${chrome}` : null;
        all.push(x.ask(run, { chrome, account }));
      } else if (what === 3) {
        const { held } = x.line;
        const one = held[pick(Math.max(1, held.length))];
        if (one !== undefined) x.line.leave(one.id);
      } else await x.clock.advance(pick(8) * 1000);
      check();
    }
    // Every tab that is open closes after a while: then each wish is served, long before its time is over.
    for (let i = 0; i < 80 && x.order.length < all.length; i++) {
      const [first] = x.line.held;
      if (first !== undefined) x.line.leave(first.id);
      await x.clock.advance(1000);
      check();
    }
    assert.equal(
      x.order.length,
      all.length,
      `seed ${seed}: ${all.filter((g) => g.code !== null).length} refused`,
    );
    x.line.stop();
  }
});
