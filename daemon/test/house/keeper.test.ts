import assert from 'node:assert/strict';
import { type Duplex, duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import type { Described } from '@xinu/proto/house';
import { Keeper } from '../../src/house/keeper.ts';
import { linesOf } from '../../src/house/lines.ts';
import type { Seen } from '../../src/house/ports.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { dev, prt } from './support/fake-house.ts';
import { lines } from './support/program.ts';

const markOf = (mark: string): Seen => ({ mark, link: 'wifi', since: 0 });
/** The other end of one start, as slow as a test wants it. */
interface Started {
  mark: string;
  theirs: Duplex;
  /** The requests that came, by their name. */
  asked: { id: number; op: string }[];
}

/** A keeper, and programs that say only what a test lets them say. */
async function kept(t: TestContext, o: { mark?: () => Promise<Seen> } = {}) {
  const clock = new FakeClock();
  const starts: Started[] = [];
  const [ups, events, downs]: [Described[], unknown[], string[]] = [[], [], []];
  let moved: (m: Seen) => void = () => undefined;
  let [stops, gone, fails] = [0, 0, 0];
  const keeper = new Keeper({
    ...{ clock, log: () => lines(), marks: () => ['a', 'b'], hasDevices: () => true },
    ...{ hasHome: () => true, onSeen: () => undefined },
    host: {
      mark: o.mark ?? (() => Promise.resolve(markOf('a'))),
      onMark: (fn) => void (moved = fn),
      start(mark) {
        const [mine, theirs] = duplexPair();
        const s: Started = { mark, theirs, asked: [] };
        linesOf(theirs, (line) => void s.asked.push(JSON.parse(line) as Started['asked'][number]));
        starts.push(s);
        return Promise.resolve({ stream: mine, onEnd: (fn) => void mine.once('close', fn) });
      },
      stop() {
        if (fails === 0) return Promise.resolve(void (stops += 1));
        fails -= 1;
        return Promise.reject(new Error('Xinu Host does not answer'));
      },
    },
    onUp: (all) => void ups.push(all),
    onEvent: (e) => void events.push(e),
    onDown: (why) => void downs.push(why),
    onMoved: () => void (gone += 1),
    onOther: () => undefined,
  });
  t.after(() => {
    for (const { theirs } of starts) theirs.destroy();
  });
  // One that a test answers later is not waited for here.
  const begun = keeper.begin();
  await clock.advance(1);
  if (o.mark === undefined) await begun;
  const say = (nth: number, m: object): void => void starts[nth]?.theirs.write(`${JSON.stringify(m)}\n`);
  return {
    ...{ clock, keeper, starts, ups, events, downs, say },
    stops: () => stops,
    failStops: (n: number) => void (fails = n),
    /** How often what was heard was forgotten. */
    gone: () => gone,
    moves: (m: Seen) => moved(m),
    /** All that the program of this start says when it is there. */
    async isUp(nth: number): Promise<void> {
      say(nth, { event: 'ready' });
      await clock.advance(1);
      const id = starts[nth]?.asked.find((a) => a.op === 'describe')?.id ?? -1;
      say(nth, { id, ok: { paired: [], states: [], reach: [{ device: dev(1), state: 'ok', since: 0 }] } });
      await clock.advance(1);
    },
  };
}
const STATE = {
  event: 'state',
  state: { part: prt(1), ability: 'power', value: 'on', at: 0, source: 'told' },
};

test('house.keeper: a start that is under way when the network changes ends at once, and what it says then counts for nothing', async (t) => {
  const k = await kept(t);
  k.say(0, { event: 'ready' });
  k.say(0, STATE);
  await k.clock.advance(1);
  assert.deepEqual([k.starts[0]?.asked.map((a) => a.op), k.events.length], [['describe'], 1]);
  k.moves(null);
  // Not after the 30 seconds that a start may take: no time has passed at all.
  await k.clock.advance(0);
  assert.deepEqual([k.stops(), k.downs, k.keeper.reach], [1, ['away'], 'away']);
  // The program had its answer ready, and tells of its devices as if nothing had been.
  k.say(0, STATE);
  await k.isUp(0);
  assert.deepEqual([k.ups, k.events.length, k.downs], [[], 1, ['away']]);
  await k.clock.advance(120_000);
  assert.equal(k.starts.length, 1);
  k.moves(markOf('b'));
  await k.clock.advance(1);
  await k.isUp(1);
  assert.deepEqual([k.starts.map((s) => s.mark), k.ups.length, k.keeper.reach], [['a', 'b'], 1, 'here']);
});

test('house.keeper: a program that runs says nothing more once the network is another one, also when that one is back at once', async (t) => {
  const k = await kept(t);
  await k.isUp(0);
  assert.deepEqual([k.ups.length, k.keeper.reach], [1, 'here']);
  k.moves(null);
  k.moves(markOf('a'));
  k.say(0, STATE);
  await k.clock.advance(1);
  assert.equal(k.events.length, 0);
  // It is asked to end, and takes its time.
  await k.clock.advance(5_000);
  assert.deepEqual(
    k.starts.map((s) => s.mark),
    ['a', 'a'],
  );
  await k.isUp(1);
  k.say(1, STATE);
  await k.clock.advance(1);
  assert.deepEqual([k.ups.length, k.events.length, k.keeper.reach], [2, 1, 'here']);
});

test('house.keeper: what was asked in one home is answered by nobody once the network is another one', async (t) => {
  const k = await kept(t);
  await k.isUp(0);
  const reading = k.keeper.client.ask('read', { part: prt(1) }, 6_000);
  const ended = assert.rejects(reading);
  await k.clock.advance(1);
  const id = k.starts[0]?.asked.find((a) => a.op === 'read')?.id ?? -1;
  k.moves(null);
  k.say(0, { id, ok: { states: [STATE.state] } });
  await ended;
  assert.equal(k.gone(), 1, 'what was heard there is forgotten');
});

test('house.keeper: the end waits for no start that is under way', async (t) => {
  const k = await kept(t);
  let hasEnded = false;
  void k.keeper.end().then(() => (hasEnded = true));
  await k.clock.advance(1);
  assert.equal(hasEnded, true);
  await k.isUp(0);
  assert.deepEqual(k.ups, []);
});

test('house.keeper: a network that is told of while it is asked for is newer than the answer', async (t) => {
  const answer = Promise.withResolvers<Seen>();
  const k = await kept(t, { mark: () => answer.promise });
  k.moves(markOf('b'));
  answer.resolve(markOf('a'));
  await k.clock.advance(1);
  assert.equal(k.keeper.mark, 'b');
  // And one that nobody could name is asked for again, though nothing moves.
  let asked = 0;
  const late = await kept(t, { mark: () => Promise.resolve((asked += 1) === 1 ? 'unknown' : markOf('a')) });
  await late.clock.advance(5_000);
  assert.deepEqual([late.keeper.place, asked], ['here', 2]);
});

test('house.keeper: a stop that fails keeps no other home from starting, and is asked for again', async (t) => {
  const k = await kept(t);
  await k.isUp(0);
  k.failStops(1);
  k.moves(markOf('b'));
  await k.clock.advance(5_001);
  assert.deepEqual(
    k.starts.map((s) => s.mark),
    ['a', 'b'],
  );
  await k.isUp(1);
  assert.equal(k.keeper.reach, 'here');
  // With nothing to start it is asked for again until it is done.
  k.failStops(1);
  const before = k.stops();
  k.moves(null);
  await k.clock.advance(5_001);
  assert.equal(k.stops(), before);
  await k.clock.advance(5_001);
  assert.equal(k.stops(), before + 1);
});

test('house.keeper: what the program could not read at first is asked for once it can', async (t) => {
  const k = await kept(t);
  await k.isUp(0);
  k.say(0, { event: 'anew' });
  await k.clock.advance(1);
  const all = k.starts[0]?.asked.filter((a) => a.op === 'describe') ?? [];
  assert.equal(all.length, 2);
  k.say(0, { id: all[1]?.id, ok: { paired: [], states: [], reach: [] } });
  await k.clock.advance(1);
  assert.equal(k.ups.length, 2);
});
