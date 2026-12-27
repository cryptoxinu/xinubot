import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_MS, MacLife, PAUSE_MS, REST_MS, WAKE_MS } from '../../src/desk/lifecycle.ts';
import { type AlwaysReady, MacReady } from '../../src/desk/ready.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeMac, FakeProxy, FakeRoom, SHUTS_DOWN_MS } from '../support/fake-mac.ts';
import { readyFacts } from './facts.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const GIB = 1024 ** 3;
const FOUR: AlwaysReady = { memoryMb: 4096, quietHour: 4 };
const EIGHT: AlwaysReady = { memoryMb: 8192, quietHour: 4 };
/** Noon, where the owner is. */
const NOON = 1_800_014_400_000;

function lab(wish: AlwaysReady | null = FOUR) {
  const clock = new FakeClock(NOON);
  const mac = new FakeMac(clock);
  const room = new FakeRoom();
  const proxy = new FakeProxy();
  const kept = { failures: 0 };
  const x = {
    ...{ clock, mac, room, proxy, kept, wish, isPaused: false, mayGoOut: true, broken: 0, short: 0 },
    isEnabled: true,
    memory: {
      severeMs: 0,
      level: 'calm' as 'calm' | 'tight' | 'short',
      quietMs: Infinity,
      freeBytes: 30 * GIB,
    },
  };
  const log = { info: () => undefined, error: () => undefined };
  const life: MacLife = new MacLife({
    ...{ clock, log, admission: room, proxy, machine: mac, kept },
    ...{ mayBegin: () => !x.isPaused, onBroken: () => void x.broken++, keeper: () => ready },
    mayGoOut: () => Promise.resolve(x.mayGoOut),
    isEnabled: () => x.isEnabled,
    isPaused: () => x.isPaused,
  });
  const ready: MacReady = new MacReady({
    ...{ clock, log, life: () => life, word: () => x.wish, mayBegin: () => !x.isPaused },
    memory: () => x.memory,
    localTime: (at) => {
      const t = new Date(at);
      return { day: t.toISOString().slice(0, 10), hour: t.getUTCHours() };
    },
    onShortInside: () => void x.short++,
  });
  return Object.assign(x, { life, ready });
}
type Lab = ReturnType<typeof lab>;

const orders = (x: Lab): string[] => x.mac.orders.map((o) => o.split(' ')[0] ?? '');
/** As the module does at the start of the daemon. */
async function begin(x: Lab): Promise<void> {
  await x.life.look('work');
  x.ready.look();
  await x.clock.advance(0);
}
/** The guest that starts now gets to its desktop. */
async function desktop(x: Lab): Promise<void> {
  x.mac.reach('ready');
  await x.clock.advance(SECOND);
  assert.equal(x.life.state, 'awake');
}
async function resting(x: Lab): Promise<void> {
  await begin(x);
  await desktop(x);
  await x.clock.advance(REST_MS);
  assert.equal(x.life.state, 'resting');
}
const sizes = (x: Lab): number[] => x.room.needs.map((n) => n.memoryBytes / GIB);

test('ready.starts: it starts with the bot, holds its place for good, and asks each minute while there is no room', async () => {
  const x = lab();
  x.room.refuses = 'host_busy';
  await begin(x);
  assert.deepEqual([x.life.state, x.ready.waitsFor?.code], ['off', 'host_busy']);
  await x.clock.advance(MINUTE);
  assert.equal(x.room.needs.length, 2);
  x.room.refuses = null;
  await x.clock.advance(MINUTE);
  await desktop(x);
  assert.deepEqual([x.ready.waitsFor, x.room.taken, x.room.needs.at(-1)?.isKept], [null, 1, true]);
  assert.deepEqual(sizes(x), [4.5, 4.5, 4.5]);
});

test('ready.spare: without the setting nothing starts by itself and nothing waits', async () => {
  const x = lab(null);
  await begin(x);
  await x.clock.advance(HOUR);
  assert.deepEqual([x.mac.orders, x.clock.waiting], [[], 0]);
  assert.ok((await x.life.start('work')).ok);
  await desktop(x);
  await x.clock.advance(IDLE_MS + SHUTS_DOWN_MS + SECOND);
  assert.deepEqual([orders(x), x.room.taken], [['start', 'stop'], 0]);
});

test('ready.comes_back: switching to always ready at the same size takes a new place', async () => {
  const x = lab(null);
  await begin(x);
  assert.ok((await x.life.start('work')).ok);
  await desktop(x);
  x.wish = FOUR;
  x.ready.look();
  assert.deepEqual([x.mac.started, x.room.taken], [1, 1]);
  x.mac.guest = null;
  await x.clock.advance(10 * SECOND);
  assert.equal(x.room.taken, 0);
  await x.clock.advance(10 * SECOND);
  assert.deepEqual([x.mac.started, x.room.taken], [2, 1]);
  assert.deepEqual(
    x.room.needs.map((need) => need.isKept),
    [false, true],
  );
  await desktop(x);
});

test('ready.rests: two minutes after the last lease it stands still with no way out, and a lease wakes it', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  const lease = x.life.hold();
  await x.clock.advance(HOUR);
  assert.equal(x.life.state, 'awake');
  lease();
  await x.clock.advance(REST_MS - 1);
  assert.equal(x.life.state, 'awake');
  await x.clock.advance(1);
  assert.deepEqual([x.life.state, x.mac.guest?.isStill, [...x.proxy.open]], ['resting', true, []]);
  assert.equal(x.room.taken, 1, 'its place stays taken');
  await x.clock.advance(3 * HOUR);
  assert.deepEqual(orders(x), ['start', 'rest']);

  // Two that need it at once get one wake, with one new credential.
  const [a, b] = await Promise.all([x.life.start('work'), x.life.start('work')]);
  assert.ok(a.ok && b.ok && a.attempt === b.attempt);
  assert.equal(x.life.act(), null, 'not before it is ready');
  await x.clock.advance(SECOND);
  assert.equal(x.life.state, 'awake');
  assert.deepEqual([orders(x), [...x.proxy.open]], [['start', 'rest', 'wake'], ['c2']]);
  assert.equal(x.room.needs.length, 1, 'it asked for no second place');
  const other = await x.life.start('personal');
  assert.ok(!other.ok && other.code === 'policy_blocked');
});

test('ready.rests: one whose standstill nobody confirms is ended by force, and comes back', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  x.mac.restHangs = true;
  await x.clock.advance(REST_MS + PAUSE_MS);
  assert.deepEqual(orders(x), ['start', 'rest', 'force']);
  assert.equal(x.proxy.open.size, 0);
  await x.clock.advance(12 * SECOND);
  assert.deepEqual(orders(x), ['start', 'rest', 'force', 'start']);
});

test('ready.wakes: one that wakes and says nothing within ten seconds has ended, and is started again', async () => {
  const x = lab();
  await resting(x);
  x.mac.isDumb = true;
  assert.ok((await x.life.start('work')).ok);
  await x.clock.advance(WAKE_MS - 1);
  assert.deepEqual([x.life.state, orders(x).at(-1)], ['starting', 'wake']);
  await x.clock.advance(1);
  assert.equal(orders(x).at(-1), 'force');
  assert.equal(x.proxy.open.size, 0);
  await x.clock.advance(12 * SECOND);
  assert.deepEqual([orders(x).at(-1), x.room.taken, x.kept.failures], ['start', 1, 0]);
});

test('ready.comes_back: after 10 seconds and one minute, and the third end in an hour is left to the owner', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  const falls = async (): Promise<void> => {
    x.mac.guest = null;
    await x.clock.advance(10 * SECOND);
    assert.notEqual(x.life.state, 'awake');
  };
  await falls();
  assert.deepEqual([x.mac.started, x.room.taken], [1, 1], 'nobody else gets its place meanwhile');
  await x.clock.advance(10 * SECOND);
  assert.equal(x.mac.started, 2);
  await desktop(x);
  await falls();
  await x.clock.advance(MINUTE - SECOND);
  assert.equal(x.mac.started, 2);
  await x.clock.advance(SECOND);
  assert.equal(x.mac.started, 3);
  await desktop(x);
  await falls();
  await x.clock.advance(HOUR);
  assert.deepEqual([x.life.state, x.broken, x.mac.started, x.room.taken], ['failed', 1, 3, 0]);
  // Set back at the Mac.
  x.life.repaired();
  x.ready.goOn();
  await x.clock.advance(0);
  assert.equal(x.mac.started, 4);
});

test('ready.comes_back: ends less than an hour apart wait longer each time, and after a quiet hour it begins anew', async () => {
  const x = lab();
  await begin(x);
  const waits: number[] = [];
  for (const apart of [50, 50, 50, 70]) {
    await desktop(x);
    const lease = x.life.hold();
    await x.clock.advance(apart * MINUTE);
    const n = x.mac.started;
    x.mac.guest = null;
    await x.clock.advance(10 * SECOND);
    const from = x.clock.elapsed();
    while (x.mac.started === n) await x.clock.advance(SECOND);
    waits.push(Math.round((x.clock.elapsed() - from) / SECOND));
    lease();
  }
  assert.deepEqual(waits, [10, 60, 300, 10]);
  assert.equal(x.broken, 0);
});

test('ready.tight: at `tight` it rests at once, or after the act in flight, and wakes after a minute without the sign', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  x.life.hold();
  const act = x.life.act();
  x.memory = { ...x.memory, level: 'tight', quietMs: 0 };
  await x.ready.shortage('tight');
  assert.deepEqual([orders(x), x.life.act()], [['start'], null], 'one act is still in flight');
  act?.();
  await x.clock.advance(0);
  assert.deepEqual([orders(x), x.life.state, x.room.taken], [['start', 'rest'], 'resting', 1]);
  const no = await x.life.start('work');
  assert.ok(!no.ok && no.code === 'host_busy');
  x.memory.quietMs = MINUTE;
  assert.ok((await x.life.start('work')).ok);
});

test('ready.tight: one that gets ready while memory is short rests at once', async () => {
  const x = lab();
  await begin(x);
  x.memory = { ...x.memory, level: 'tight', quietMs: 0 };
  await x.ready.shortage('tight');
  assert.deepEqual([orders(x), x.life.state], [['start'], 'starting']);
  x.mac.reach('ready');
  await x.clock.advance(SECOND);
  assert.deepEqual([orders(x), x.life.state, x.proxy.open.size], [['start', 'rest'], 'resting', 0]);
});

test('ready.tight: one that has ended does not start while memory is short, though its place is still its own', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  x.memory = { ...x.memory, level: 'tight', quietMs: 0 };
  x.mac.guest = null;
  await x.clock.advance(5 * MINUTE);
  assert.deepEqual([orders(x), x.ready.waitsFor?.code, x.room.taken], [['start'], 'host_busy', 1]);
  x.memory = { ...x.memory, level: 'calm', quietMs: Infinity };
  await x.clock.advance(MINUTE);
  await desktop(x);
  assert.deepEqual([orders(x), sizes(x)], [['start', 'start'], [4.5]], 'it asked for no second place');
});

test('ready.signature: without it one that rests does not wake, and goes', async () => {
  const x = lab();
  await resting(x);
  x.isEnabled = false;
  x.mac.known = readyFacts({ isEnabled: false });
  const no = await x.life.start('work');
  assert.ok(!no.ok && no.code === 'policy_blocked');
  await x.clock.advance(HOUR);
  assert.deepEqual([orders(x), x.life.state, x.proxy.issued], [['start', 'rest', 'stop'], 'off', 1]);
});

test('ready.restart: a retained place waits for fresh capacity without giving up its reservation', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  x.room.freeBytes = 12 * GIB;
  x.mac.guest = null;
  await x.clock.advance(MINUTE);
  assert.deepEqual([x.mac.started, x.room.taken, x.ready.waitsFor?.code], [1, 1, 'host_busy']);
  x.room.freeBytes = 16 * GIB;
  await x.clock.advance(MINUTE);
  assert.deepEqual([x.mac.started, x.room.taken], [2, 1]);
});

test('ready.short: the recovery delay alone never shuts a guest down', async () => {
  const x = lab();
  await resting(x);
  x.memory = { ...x.memory, level: 'short', quietMs: 0 };
  await x.ready.shortage('short');
  x.memory.quietMs = MINUTE;
  await x.clock.advance(6 * MINUTE);
  assert.deepEqual(orders(x), ['start', 'rest']);
});

test('ready.short: five minutes of `short` shut it down and give its place back, and with calm it starts again', async () => {
  const x = lab();
  await resting(x);
  x.memory = { ...x.memory, level: 'short', quietMs: 0 };
  await x.ready.shortage('short');
  await x.clock.advance(4 * MINUTE);
  assert.deepEqual(orders(x), ['start', 'rest']);
  x.memory.severeMs = 5 * MINUTE;
  await x.clock.advance(2 * MINUTE + SHUTS_DOWN_MS);
  assert.deepEqual([orders(x), x.life.state, x.room.taken], [['start', 'rest', 'stop'], 'off', 0]);
  await x.clock.advance(HOUR);
  assert.equal(x.mac.started, 1);
  x.memory = { ...x.memory, level: 'calm', quietMs: Infinity };
  await x.clock.advance(MINUTE);
  assert.equal(x.mac.started, 2);
});

test('ready.disk: when others need the disk it shuts down and holds nothing', async () => {
  const x = lab();
  await resting(x);
  await x.ready.shortage('disk');
  await x.clock.advance(SHUTS_DOWN_MS + SECOND);
  assert.deepEqual([orders(x), x.life.state, x.room.taken], [['start', 'rest', 'stop'], 'off', 0]);
});

test('ready.pause: a Pause halts it and it stays halted, without a way out, until the owner goes on', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  x.life.hold();
  x.isPaused = true;
  await x.life.pause();
  assert.deepEqual([x.life.state, x.mac.guest?.isStill, x.proxy.open.size], ['resting', true, 0]);
  await x.clock.advance(20 * HOUR);
  assert.deepEqual(orders(x), ['start', 'rest'], 'also in the quiet hour');
  const no = await x.life.start('work');
  assert.ok(!no.ok && no.code === 'paused');
  x.isPaused = false;
  x.ready.goOn();
  assert.ok((await x.life.start('work')).ok);

  // A wake that is under way when the Pause comes opens nothing.
  const y = lab();
  await resting(y);
  const waking = y.life.start('work');
  y.isPaused = true;
  await y.life.pause();
  const answer = await waking;
  assert.ok(!answer.ok && answer.code === 'paused');
  assert.deepEqual([orders(y), y.proxy.open.size, y.life.state], [['start', 'rest'], 0, 'resting']);

  // One that is not there is not waited for, so Health has nothing to say of it.
  const z = lab();
  z.isPaused = true;
  await begin(z);
  await z.clock.advance(3 * MINUTE);
  assert.deepEqual([orders(z), z.ready.waitsFor], [[], null]);
});

test('home.unknown: after a day without the address of the home nothing starts and nothing wakes', async () => {
  const x = lab();
  x.mayGoOut = false;
  await begin(x);
  assert.deepEqual(
    [orders(x), x.ready.waitsFor?.code, x.proxy.issued, x.room.taken],
    [[], 'tool_failed', 0, 0],
  );
  assert.match(x.ready.waitsFor?.why ?? '', /which address your home has/);
  x.mayGoOut = true;
  await x.clock.advance(MINUTE);
  await desktop(x);
  await x.clock.advance(REST_MS);
  x.mayGoOut = false;
  const no = await x.life.start('work');
  assert.ok(!no.ok && no.code === 'tool_failed');
  assert.deepEqual([orders(x), x.life.state, x.proxy.open.size], [['start', 'rest'], 'resting', 0]);
  x.mayGoOut = true;
  assert.ok((await x.life.start('work')).ok);
});

test('ready.stop: a Stop ends it and it stays off until somebody needs it', async () => {
  const x = lab();
  await resting(x);
  x.ready.stopped();
  await x.life.stop();
  await x.clock.advance(HOUR);
  assert.deepEqual([orders(x), x.life.state, x.room.taken], [['start', 'rest', 'stop'], 'off', 0]);
  x.ready.wanted();
  assert.ok((await x.life.start('work')).ok);
  await desktop(x);
  await x.clock.advance(REST_MS);
  assert.equal(x.life.state, 'resting');
});

test('ready.quiet_hour: once a day it is awake for 20 minutes without a way out, and never while somebody needs it', async () => {
  const x = lab();
  await resting(x);
  // From noon to four in the morning.
  await x.clock.advance(16 * HOUR);
  assert.deepEqual([orders(x).at(-1), x.mac.guest?.isStill, x.proxy.open.size], ['air', false, 0]);
  assert.equal(x.life.state, 'resting', 'for everybody else it rests');
  await x.clock.advance(21 * MINUTE);
  assert.deepEqual(orders(x), ['start', 'rest', 'air', 'rest']);
  await x.clock.advance(HOUR);
  assert.equal(x.mac.orders.length, 4, 'once a day');
  // The next day somebody comes in the middle of it, and gets a way out.
  await x.clock.advance(22 * HOUR + 45 * MINUTE);
  assert.equal(orders(x).at(-1), 'air');
  assert.ok((await x.life.start('work')).ok);
  const lease = x.life.hold();
  await x.clock.advance(HOUR);
  assert.deepEqual([orders(x).at(-1), x.life.state, x.proxy.open.size], ['wake', 'awake', 1]);
  // The third day it is in use all the time.
  const before = x.mac.orders.length;
  await x.clock.advance(24 * HOUR);
  assert.equal(x.mac.orders.length, before);
  lease();
});

test('ready.quiet_hour: once a week it starts anew with 8 GB beside it, and two weeks late are said', async () => {
  const x = lab();
  x.mac.first = 'ready';
  await resting(x);
  x.memory.freeBytes = 7 * GIB;
  await x.clock.advance(13 * 24 * HOUR);
  assert.deepEqual([x.mac.started, x.ready.isLate], [1, false]);
  await x.clock.advance(24 * HOUR);
  assert.equal(x.ready.isLate, true);
  x.memory.freeBytes = 8 * GIB;
  await x.clock.advance(24 * HOUR);
  assert.deepEqual([x.mac.started, x.ready.isLate, x.room.taken], [2, false, 1]);
  assert.equal(x.room.needs.length, 1, 'its place stayed taken');
});

test('ready.size: from 4 to 8 GB and back is one restart each, with the same disk, and waits for whoever needs it', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  const lease = x.life.hold();
  x.wish = EIGHT;
  x.ready.look();
  await x.clock.advance(HOUR);
  assert.deepEqual(orders(x), ['start'], 'somebody is at work');
  lease();
  await x.clock.advance(REST_MS + SHUTS_DOWN_MS + SECOND);
  assert.deepEqual(orders(x), ['start', 'stop', 'start']);
  await desktop(x);
  assert.deepEqual([sizes(x), x.room.taken, x.life.attempt?.memoryMb], [[4.5, 8.5], 1, 8192]);
  await x.clock.advance(REST_MS);
  // It is idle, so it changes at once.
  x.wish = FOUR;
  x.ready.look();
  await x.clock.advance(SHUTS_DOWN_MS + SECOND);
  assert.deepEqual([sizes(x), x.life.attempt?.memoryMb], [[4.5, 8.5, 4.5], 4096]);
  assert.equal(x.kept.failures, 0);
});

test('ready.size: without room for 8 GB it comes back with 4, says so, and tries again in the quiet hour', async () => {
  const x = lab();
  x.mac.first = 'ready';
  x.room.freeBytes = 13 * GIB;
  await resting(x);
  x.wish = EIGHT;
  x.ready.look();
  await x.clock.advance(SHUTS_DOWN_MS + SECOND);
  assert.deepEqual([sizes(x), x.life.attempt?.memoryMb], [[4.5, 8.5, 4.5], 4096]);
  assert.equal(x.ready.isSmaller, true);
  await desktop(x);
  await x.clock.advance(10 * HOUR);
  assert.equal(x.mac.started, 2, 'not again and again');
  // In that night there is no room either, and then it is not shut down for nothing.
  x.memory.freeBytes = 10 * GIB;
  await x.clock.advance(7 * HOUR);
  assert.equal(x.mac.started, 2);
  x.memory.freeBytes = 13 * GIB;
  x.room.freeBytes = 17 * GIB;
  await x.clock.advance(24 * HOUR);
  assert.deepEqual([x.life.attempt?.memoryMb, x.ready.isSmaller], [8192, false]);
});

test('ready.size: while memory is short the size that was chosen waits, and no smaller one takes its place', async () => {
  const x = lab();
  await resting(x);
  x.memory = { ...x.memory, level: 'tight', quietMs: 0 };
  x.room.refuses = 'host_busy';
  x.wish = EIGHT;
  x.ready.look();
  await x.clock.advance(5 * MINUTE);
  assert.deepEqual([x.mac.started, new Set(sizes(x).slice(1))], [1, new Set([8.5])]);
  x.memory = { ...x.memory, level: 'calm', quietMs: Infinity };
  x.room.refuses = null;
  await x.clock.advance(MINUTE);
  await desktop(x);
  assert.deepEqual([x.life.attempt?.memoryMb, x.ready.isSmaller], [8192, false]);
});

test('ready.size: when the owner chooses spare hours again, one that rests goes and holds nothing', async () => {
  const x = lab();
  await resting(x);
  x.wish = null;
  x.ready.look();
  await x.clock.advance(SHUTS_DOWN_MS + SECOND);
  assert.deepEqual([x.life.state, x.room.taken, x.clock.waiting], ['off', 0, 0]);
});

test('ready.short_inside: a level that is not normal for five minutes or 2 GB of swap, and a clean start that night', async () => {
  const x = lab();
  x.mac.first = 'ready';
  await begin(x);
  await desktop(x);
  const lease = x.life.hold();
  const inside = { level: 'normal' as const, swapBytes: 0, diskFreeBytes: 20e9 };
  x.mac.inside = { ...inside, level: 'warn' };
  await x.clock.advance(4 * MINUTE);
  assert.deepEqual([x.ready.inside.isShort, x.short], [false, 0]);
  await x.clock.advance(2 * MINUTE);
  assert.deepEqual([x.ready.inside.isShort, x.short], [true, 1]);
  x.mac.inside = inside;
  await x.clock.advance(MINUTE);
  assert.equal(x.ready.inside.isShort, false);
  x.mac.inside = { ...inside, swapBytes: 2 * GIB };
  await x.clock.advance(MINUTE);
  assert.deepEqual([x.ready.inside.isShort, x.short], [true, 2]);
  assert.equal(x.life.state, 'awake', 'nothing is ended for it');
  lease();
  await x.clock.advance(17 * HOUR);
  assert.equal(x.mac.started, 2);
});

test('ready.rests: an act holds up the two minutes, and they begin anew at its end', async () => {
  const x = lab();
  await begin(x);
  await desktop(x);
  await x.clock.advance(REST_MS - SECOND);
  const done = x.life.act();
  assert.ok(done);
  await x.clock.advance(2 * REST_MS);
  assert.equal(x.life.state, 'awake');
  done();
  await x.clock.advance(REST_MS - 1);
  assert.equal(x.life.state, 'awake');
  await x.clock.advance(1);
  assert.equal(x.life.state, 'resting');
});
