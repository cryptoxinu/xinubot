import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { linesOf } from '../../src/house/lines.ts';
import { type Answer, type Send, toNear } from '../../src/house/near/wire.ts';
import { type Aim, type Asked, type Home, Nears } from '../../src/house/nears.ts';
import type { NearSide } from '../../src/house/ports.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/scripted-client.ts';

/** One process as this test plays it. It keeps every key that it was ever given. */
interface Played {
  slot: number;
  port: number;
  mark: string;
  keys: Set<string>;
  asked: Send[];
  answer: (a?: object) => void;
  /** Says this as it is. */
  raw: (text: string) => void;
  end: () => void;
  hasEnded: boolean;
}
class PlayedHost implements NearSide {
  readonly all: Played[] = [];
  starts = 0;
  stops = 0;
  /** Waited for before a process is there. */
  before: Promise<void> = Promise.resolve();
  /** Waited for before one is ended. */
  beforeEnd: Promise<void> = Promise.resolve();
  isMute = false;
  /** Answers by itself. */
  isQuick = true;
  /** So many words to end one do not arrive. */
  lost = 0;

  get running(): Played[] {
    return this.all.filter((p) => !p.hasEnded);
  }
  async start(slot: number, port: number, mark: string): ReturnType<NearSide['start']> {
    this.starts += 1;
    await this.before;
    assert.ok(!this.running.some((p) => p.slot === slot), 'two processes in one place');
    const [mine, its] = duplexPair();
    const ended = Promise.withResolvers<void>();
    const say = (m: object): void => void (its.writable && its.write(`${JSON.stringify(m)}\n`));
    const p: Played = {
      ...{ slot, port, mark, keys: new Set(), asked: [], hasEnded: false },
      answer: (a = { status: 200, type: 'text/plain', body: '' }) => say({ id: p.asked.at(-1)?.id, ...a }),
      raw: (text) => void (its.writable && its.write(text)),
      end: () => {
        p.hasEnded = true;
        its.destroy();
        ended.resolve();
      },
    };
    linesOf(its, (line) => {
      const q = toNear(line);
      p.asked.push(q);
      for (const [, value] of q.headers) p.keys.add(value);
      if (this.isQuick) p.answer();
    });
    its.once('close', p.end);
    this.all.push(p);
    if (!this.isMute) say({ event: 'ready' });
    return { stream: mine, onEnd: (fn) => void ended.promise.then(fn) };
  }
  async stop(slot: number): Promise<void> {
    this.stops += 1;
    await this.beforeEnd;
    if (this.lost > 0) {
      this.lost -= 1;
      throw new Error('Xinu Host does not answer');
    }
    for (const p of this.running) if (p.slot === slot) p.end();
  }
}
const isAway = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_away';
const isGivenUp = (e: unknown): boolean =>
  e instanceof XinuError && e.code === 'house_no_answer' && /given up before it was sent/.test(e.message);

function made(t: TestContext): {
  host: PlayedHost;
  clock: FakeClock;
  nears: Nears;
  home: Home & { isHere: boolean; moves: (mark: string) => void };
  ask: (device: string, more?: Partial<Aim>) => Promise<Answer>;
} {
  const [host, clock] = [new PlayedHost(), new FakeClock()];
  const home = {
    ...{ isHere: true, mark: 'home', turn: 0 },
    moves(mark: string): void {
      [home.mark, home.turn] = [mark, home.turn + 1];
    },
  };
  const log = () => ({ info: () => undefined, error: () => undefined });
  const where = (): Home => {
    if (!home.isHere) throw new XinuError('house_not_home', 'not at home');
    return { mark: home.mark, turn: home.turn };
  };
  const nears = new Nears({ host, clock, log, home: where });
  t.after(() => nears.end());
  const q = (device: string): Asked => ({
    ...{ address: '192.0.2.20', interface: 'en0', method: 'GET', path: '/' },
    ...{ headers: [['x-key', `key of ${device}`]], body: null },
  });
  return {
    host,
    clock,
    nears,
    home,
    async ask(device, more = {}) {
      const { mark, turn } = home;
      const aim: Aim = { port: 80, home: { mark, turn }, until: Infinity, last: () => 'go', ...more };
      const a = await nears.ask(device, aim, q(device));
      return a === 'again' ? assert.fail('it was sent back') : a;
    },
  };
}

test('house.nears.ends: the process of a device starts with the first request and ends a minute after the last answer', async (t) => {
  const { host, clock, ask } = made(t);
  assert.equal(host.all.length, 0);
  await ask('lamp');
  await clock.advance(59_999);
  await ask('lamp');
  assert.equal(host.all.length, 1);
  await clock.advance(59_999);
  assert.equal(host.running.length, 1);
  await clock.advance(1);
  assert.equal(host.running.length, 0);
  await ask('lamp');
  assert.equal(host.all.length, 2, 'the next request starts it anew');
});

test('house.nears.one: no process is ever given the key of a second device, or reaches a second port', async (t) => {
  const { host, ask } = made(t);
  for (let i = 0; i < 3; i++) for (const n of [1, 2, 3, 4, 5, 6]) await ask(`lamp ${n}`, { port: 8000 + n });
  await ask('lamp 6', { port: 9000 });
  assert.ok(host.all.length > 6, 'more devices than places, so places were given on');
  for (const p of host.all) assert.equal(p.keys.size, 1);
  assert.equal(host.running.length, 4);
  assert.deepEqual(host.running.map((p) => p.port).sort(), [8004, 8005, 8006, 9000]);
  // Most things at home have the same port, and that makes them no better known to each other.
  await ask('fan');
  await ask('plug');
  for (const p of host.all) assert.equal(p.keys.size, 1);
});

test('house.nears.waits: with four at work a fifth device waits, and the longest idle one makes room', async (t) => {
  const { host, clock, ask } = made(t);
  host.isQuick = false;
  const all = [1, 2, 3, 4].map((n) => ask(`lamp ${n}`));
  await until(() => host.all.length === 4 && host.all.every((p) => p.asked.length === 1), 'four at work');
  const fifth = ask('lamp 5');
  await clock.advance(0);
  assert.equal(host.all.length, 4);
  host.all[1]?.answer();
  await all[1];
  await until(() => host.all[4]?.asked.length === 1, 'the fifth');
  assert.equal(host.all[4]?.slot, host.all[1]?.slot);
  for (const p of host.running) p.answer();
  await Promise.all([...all, fifth]);
});

test('house.nears.ends: a request to the same device waits for the one before it, and its own time begins then', async (t) => {
  const { host, clock, ask } = made(t);
  host.isQuick = false;
  const [one, two] = [ask('lamp'), ask('lamp')];
  await until(() => host.all[0]?.asked.length === 1, 'the first');
  await clock.advance(9_000);
  host.all[0]?.answer({ failed: 'no_answer' });
  assert.deepEqual(await one, { id: 1, failed: 'no_answer' });
  await until(() => host.all[0]?.asked.length === 2, 'the second');
  await clock.advance(9_000);
  host.all[0]?.answer();
  assert.ok('status' in (await two));
  assert.equal(host.all.length, 1);
});

test('house.nears.ends: one that falls, says nothing or does not start fails who waits, and the next request starts another', async (t) => {
  const { host, clock, ask } = made(t);
  host.isQuick = false;
  const fell = assert.rejects(ask('lamp'), isAway);
  await until(() => host.all[0]?.asked.length === 1, 'the request');
  host.all[0]?.end();
  await fell;

  const silent = assert.rejects(ask('lamp'), (e: XinuError) => e.code === 'house_no_answer');
  await until(() => host.all[1]?.asked.length === 1, 'the request to the second');
  await clock.advance(12_000);
  await silent;
  await until(() => host.running.length === 0, 'its end');

  host.isMute = true;
  const mute = assert.rejects(ask('lamp'), isAway);
  await until(() => host.all.length === 3, 'the third');
  await clock.advance(10_000);
  await mute;
  await until(() => host.running.length === 0, 'the end of one that never was ready');
  host.isMute = false;
  host.isQuick = true;
  await ask('lamp');
});

test('house.nears.leaves: without its connector or away from home nothing runs, and what waited for a place is refused', async (t) => {
  const { host, clock, nears, home, ask } = made(t);
  await ask('lamp');
  await ask('fan');
  await nears.leave('lamp');
  assert.deepEqual(
    host.running.map((p) => [...p.keys]),
    [['key of fan']],
  );
  await nears.leave('fan');
  host.isQuick = false;
  const all = [1, 2, 3, 4].map((n) => assert.rejects(ask(`lamp ${n}`), isAway));
  const fifth = assert.rejects(ask('lamp 5'), (e: XinuError) => e.code === 'house_not_home');
  await until(() => host.running.every((p) => p.asked.length === 1) && host.running.length === 4, 'four');
  home.isHere = false;
  await nears.leaveAll();
  await Promise.all([...all, fifth]);
  assert.equal(host.running.length, 0);
  assert.equal(clock.waiting, 0);
});

test('house.nears.leaves: a start that is under way is given up at once, and leaves no process behind', async (t) => {
  const { host, nears, ask } = made(t);
  const [go, ends] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  [host.before, host.beforeEnd] = [go.promise, ends.promise];
  const gone = assert.rejects(ask('lamp'), isAway);
  await until(() => host.starts === 1, 'the start');
  const left = nears.leave('lamp');
  await until(() => host.stops === 1, 'the word to give it up');
  go.resolve();
  await gone;
  ends.resolve();
  await left;
  // This host started it all the same. It was asked nothing, and it is ended.
  assert.deepEqual(
    host.all.map((p) => [p.asked.length, p.hasEnded]),
    [[0, true]],
  );
});

test('house.nears.network: in another home of the owner nothing goes on of the one before, and what was heard there is asked nothing', async (t) => {
  const { host, home, ask } = made(t);
  await ask('lamp');
  home.moves('other home');
  await assert.rejects(ask('lamp', { home: { mark: 'home', turn: 0 } }), isAway);
  assert.equal(host.all[0]?.asked.length, 1, 'it was heard in the network that is gone');
  await ask('lamp');
  assert.deepEqual(
    host.all.map((p) => [p.mark, p.asked.length, p.hasEnded]),
    [
      ['home', 1, true],
      ['other home', 1, false],
    ],
  );
  // The network changes while a process starts.
  const go = Promise.withResolvers<void>();
  host.before = go.promise;
  const late = assert.rejects(ask('fan'), isAway);
  await until(() => host.starts === 3, 'the start');
  home.moves('home');
  go.resolve();
  await late;
  assert.equal(host.all[2]?.asked.length, 0);
  // Away and back at once: the same name, and yet the one before is over.
  await ask('lamp');
  home.moves('other home');
  home.moves('home');
  await ask('lamp');
  assert.deepEqual(
    host.all.slice(3).map((p) => [p.mark, p.asked.length, p.hasEnded]),
    [
      ['home', 1, true],
      ['home', 1, false],
    ],
  );
});

test('house.nears.waits: room is made by the one that nobody has asked for the longest, and not by the first that came', async (t) => {
  const { host, clock, ask } = made(t);
  for (const n of [1, 2, 3, 4]) {
    await ask(`lamp ${n}`);
    await clock.advance(1_000);
  }
  await ask('lamp 1');
  await ask('lamp 5');
  assert.deepEqual(
    host.all.map((p) => p.hasEnded),
    [false, true, false, false, false],
  );
});

test('house.nears.gives_up: what has not gone out when whoever asked waits no longer never goes out', async (t) => {
  const { host, clock, ask } = made(t);
  host.isQuick = false;
  // Behind one to the same device, which says nothing.
  const first = ask('lamp 1');
  await until(() => host.all[0]?.asked.length === 1, 'the first');
  const over = new AbortController();
  const behind = assert.rejects(ask('lamp 1', { signal: over.signal }), isGivenUp);
  await clock.advance(0);
  over.abort();
  host.all[0]?.answer();
  await Promise.all([first, behind]);
  assert.equal(host.all[0]?.asked.length, 1);

  // While every place is taken. It hears it at once.
  const four = [1, 2, 3, 4].map((n) => ask(`lamp ${n}`));
  await until(() => host.running.length === 4 && host.running.every((p) => p.asked.length > 0), 'four');
  await until(() => host.all[0]?.asked.length === 2, 'the first one again');
  const late = new AbortController();
  const fifth = assert.rejects(ask('lamp 5', { signal: late.signal }), isGivenUp);
  await clock.advance(0);
  late.abort();
  await fifth;
  for (const p of host.running) p.answer();
  await Promise.all(four);
  assert.equal(host.starts, 4);

  // While its process starts.
  const [go, gone] = [Promise.withResolvers<void>(), new AbortController()];
  host.before = go.promise;
  const starting = assert.rejects(ask('lamp 6', { signal: gone.signal }), isGivenUp);
  await until(() => host.starts === 5, 'the start');
  gone.abort();
  go.resolve();
  await starting;
  assert.deepEqual(host.all.at(-1)?.asked, []);
});

test('house.nears.leaves: one that waits for a place and is left never starts', async (t) => {
  const { host, clock, nears, ask } = made(t);
  host.isQuick = false;
  const four = [1, 2, 3, 4].map((n) => ask(`lamp ${n}`));
  await until(() => host.all.length === 4 && host.all.every((p) => p.asked.length === 1), 'four at work');
  const fifth = assert.rejects(ask('lamp 5'), isAway);
  await clock.advance(0);
  await nears.leave('lamp 5');
  await fifth;
  for (const p of host.all) p.answer();
  await Promise.all(four);
  assert.equal(host.starts, 4);
});

test('house.nears.leaves: a first word to end it that does not arrive is followed by a second one', async (t) => {
  const { host, nears, ask } = made(t);
  const go = Promise.withResolvers<void>();
  host.before = go.promise;
  const gone = assert.rejects(ask('lamp'), isAway);
  await until(() => host.starts === 1, 'the start');
  host.lost = 1;
  const left = nears.leave('lamp');
  await until(() => host.stops === 1, 'the word to give it up');
  go.resolve();
  await Promise.all([gone, left]);
  assert.equal(host.stops, 2);
  assert.equal(host.running.length, 0);
});

test('house.nears.starts: a host that is slow leaves the program less time, and both have ten seconds together', async (t) => {
  const { host, clock, ask } = made(t);
  const go = Promise.withResolvers<void>();
  [host.before, host.isMute] = [go.promise, true];
  let isOver = false;
  const gone = assert.rejects(ask('lamp'), isAway).then(() => {
    isOver = true;
  });
  await until(() => host.starts === 1, 'the start');
  await clock.advance(9_000);
  go.resolve();
  await until(() => host.all.length === 1, 'the program');
  await clock.advance(999);
  assert.equal(isOver, false);
  await clock.advance(1);
  assert.equal(isOver, true);
  await gone;
});

test('house.nears.network: what waits behind another request is not written in a second home, and an answer from before counts for nothing', async (t) => {
  const { host, clock, home, ask } = made(t);
  host.isQuick = false;
  const all = [ask('lamp'), ask('lamp')].map((x) => assert.rejects(x, isAway));
  await until(() => host.all[0]?.asked.length === 1, 'the first');
  await clock.advance(0);
  home.moves('other home');
  host.all[0]?.answer();
  await Promise.all(all);
  assert.equal(host.all[0]?.asked.length, 1);
});

test('house.nears.ends: a program that says a line without an end, or none of ours, is ended', async (t) => {
  const { host, ask } = made(t);
  host.isQuick = false;
  for (const [n, said] of ['x'.repeat(600 * 1024), '{"id":1}\n', 'lamp\n'].entries()) {
    const gone = assert.rejects(ask('lamp'), isAway);
    await until(() => host.all[n]?.asked.length === 1, `the request ${n}`);
    host.all[n]?.raw(said);
    await gone;
    await until(() => host.running.length === 0, 'its end');
  }
});

test('house.nears.time: one end holds from the tap to the last byte, and the line says it to the program', async (t) => {
  const { host, clock, ask } = made(t);
  const end = (ms: number) => ({ until: clock.elapsed() + ms });
  await ask('lamp', end(4_000));
  assert.deepEqual([host.all[0]?.asked[0]?.ms, host.all[0]?.asked[0]?.by], [4_000, clock.now() + 4_000]);
  await ask('lamp', end(60_000));
  assert.equal(host.all[0]?.asked[1]?.ms, 10_000, 'the program gives no request more');

  // Its time is over while its program starts, behind another request, and while every place is taken.
  const go = Promise.withResolvers<void>();
  host.before = go.promise;
  const starting = assert.rejects(ask('fan', end(2_000)), isGivenUp);
  await until(() => host.starts === 2, 'the start');
  await clock.advance(2_000);
  go.resolve();
  await starting;
  assert.deepEqual(host.all[1]?.asked, []);
  host.isQuick = false;
  const first = ask('lamp', end(8_000));
  await until(() => host.all[0]?.asked.length === 3, 'the first');
  const behind = assert.rejects(ask('lamp', end(3_000)), isGivenUp);
  await clock.advance(3_000);
  host.all[0]?.answer();
  await Promise.all([first, behind]);
  assert.equal(host.all[0]?.asked.length, 3);
});

test('house.nears.last: the last word on an address is asked for when its program is ready, right before the line', async (t) => {
  const { host, clock, nears } = made(t);
  const go = Promise.withResolvers<void>();
  host.before = go.promise;
  const words: ('again' | 'go')[] = ['again', 'go'];
  const written: number[] = [];
  const last = (): 'again' | 'go' => {
    written.push(host.all[0]?.asked.length ?? -1);
    return words.shift() ?? 'go';
  };
  const q: Asked = {
    ...{ address: '192.0.2.20', interface: 'en0', method: 'GET', path: '/' },
    ...{ headers: [], body: null },
  };
  const aim: Aim = { port: 80, home: { mark: 'home', turn: 0 }, until: clock.elapsed() + 9_000, last };
  const said = nears.ask('lamp', aim, q);
  await until(() => host.starts === 1, 'the start');
  assert.deepEqual(written, [], 'nobody is asked before there is a program');
  go.resolve();
  assert.equal(await said, 'again');
  assert.deepEqual(host.all[0]?.asked, []);
  assert.ok((await nears.ask('lamp', aim, q)) !== 'again');
  assert.deepEqual(written, [0, 0]);
  assert.equal(host.starts, 1, 'the program that is there waits for it');
});
