import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BACK_MS,
  IDLE_MS,
  MacLife,
  type MacParts,
  PAUSE_MS,
  READY_MS,
  SHUTDOWN_MS,
  type StartAnswer,
} from '../../src/desk/lifecycle.ts';
import { XinuError } from '../../src/errors.ts';
import { GB } from '../../src/desk/room.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeMac, FakeProxy, FakeRoom, SHUTS_DOWN_MS } from '../support/fake-mac.ts';
import { readyFacts } from './facts.ts';

function lab() {
  const clock = new FakeClock();
  const mac = new FakeMac(clock);
  const room = new FakeRoom();
  const proxy = new FakeProxy();
  const kept = { failures: 0 };
  const x = {
    clock,
    mac,
    room,
    proxy,
    kept,
    isPaused: false,
    isEnabled: true,
    broken: 0,
    errors: [] as string[],
  };
  const daemon = (
    onFacts: NonNullable<MacParts['onFacts']> = () => undefined,
    mayGoOut = () => Promise.resolve(true),
  ): MacLife =>
    new MacLife({
      ...{ clock, admission: room, proxy, machine: mac, kept },
      log: { info: () => undefined, error: (event) => void x.errors.push(event) },
      isPaused: () => x.isPaused,
      isEnabled: () => x.isEnabled,
      onFacts,
      mayGoOut,
      onBroken: () => void x.broken++,
    });
  return Object.assign(x, { daemon, life: daemon() });
}
type Lab = ReturnType<typeof lab>;

/** Nothing of a guest is left: no process, no place among the large parts, no way to the web. */
function nothingLeft(x: Lab): void {
  assert.equal(x.mac.guest, null);
  assert.equal(x.room.taken, 0);
  assert.deepEqual([...x.proxy.open], []);
}
async function started(x: Lab): Promise<number> {
  const answer = await x.life.start('work');
  assert.ok(answer.ok, JSON.stringify(answer));
  return answer.attempt;
}
async function awake(x: Lab): Promise<number> {
  const attempt = await started(x);
  x.mac.reach('ready');
  await x.clock.advance(1000);
  assert.equal(x.life.state, 'awake');
  return attempt;
}
const code = (a: StartAnswer): string => (a.ok ? 'started' : a.code);
/** The orders without their numbers. */
const orders = (x: Lab): string[] => x.mac.orders.map((o) => o.split(' ')[0] ?? '');

for (const checking of [true, false]) {
  test(`lifecycle: stale ${checking ? 'precheck' : 'start'} cannot discover home after deletion`, async (t) => {
    const x = lab();
    const discover = t.mock.fn(() => Promise.resolve(true));
    const life = x.daemon(undefined, discover);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    t.mock.method(
      x.mac,
      'facts',
      async () => {
        entered.resolve();
        await release.promise;
        return readyFacts();
      },
      { times: 1 },
    );
    const pending = checking ? life.precheck('work', 'start') : life.start('work');
    await entered.promise;
    x.mac.known = readyFacts({ guestSpace: null });
    await life.look('work', true);
    release.resolve();
    assert.equal((await pending).ok, false);
    assert.equal(discover.mock.callCount(), 0);
    nothingLeft(x);
  });
}

test('lifecycle: Shut Down supersedes a guest change while its facts are on the way', async () => {
  const { mac, daemon } = lab();
  const changes: boolean[] = [];
  const life = daemon((_, changed) => void changes.push(changed));
  const late = Promise.withResolvers<void>();
  mac.beforeFacts = () => late.promise;
  const change = life.look('work', true);
  await life.stop({ owner: true });
  late.resolve();
  await change;
  assert.deepEqual(changes, [false]);
});

test('lifecycle: a timed out change waits for the next confirmed facts', async () => {
  const { mac, daemon } = lab();
  const changes: boolean[] = [];
  const life = daemon((_, changed) => void changes.push(changed));
  await life.look('work');
  mac.beforeFacts = () => Promise.reject(new XinuError('timeout', 'timed out'));
  await assert.rejects(life.look('work', true), /timed out/);
  mac.beforeFacts = () => Promise.resolve();
  await life.look('work');
  await life.look('work');
  assert.deepEqual(changes, [false, true, false]);
});

for (const failsFirst of [true, false]) {
  test(`lifecycle: deletion survives a newer timeout that settles ${failsFirst ? 'first' : 'last'}`, async () => {
    const { clock, mac, life } = lab();
    await life.look('work');
    mac.known = readyFacts({ guestSpace: null });
    const deletion = Promise.withResolvers<void>();
    mac.beforeFacts = () => deletion.promise;
    const changed = life.look('work', true);
    const timeout = Promise.withResolvers<void>();
    mac.beforeFacts = () => timeout.promise;
    const poll = assert.rejects(life.look('work'), /timed out/);
    clock.setTimer(failsFirst ? 1 : 2, () => timeout.reject(new XinuError('timeout', 'timed out')));
    clock.setTimer(failsFirst ? 2 : 1, () => deletion.resolve());
    await clock.advance(2);
    await Promise.all([changed, poll]);
    assert.equal(life.state, 'not_configured');
    assert.equal(life.facts?.guestSpace, null);
  });
}

test('lifecycle: unsupported clears the guest and outranks a late success', async () => {
  const { clock, mac, daemon } = lab();
  const seen: (string | null)[] = [];
  const life = daemon((facts) => void seen.push(facts?.guestSpace ?? null));
  await life.look('work');
  const late = Promise.withResolvers<void>();
  mac.beforeFacts = () => late.promise;
  const old = life.look('work');
  mac.beforeFacts = () => Promise.reject(new XinuError('unsupported', 'no guest support'));
  await assert.rejects(life.look('work'), /no guest support/);
  clock.setTimer(1, () => late.resolve());
  await clock.advance(1);
  assert.equal((await old).guestSpace, 'work');
  assert.equal(life.facts, null);
  assert.deepEqual(seen, ['work', null]);
});

test('lifecycle: late unsupported cannot clear a newer guest', async () => {
  const { clock, mac, daemon } = lab();
  const seen: (string | null)[] = [];
  const life = daemon((facts) => void seen.push(facts?.guestSpace ?? null));
  const late = Promise.withResolvers<void>();
  mac.beforeFacts = () => late.promise;
  const old = assert.rejects(life.look('work'), /no guest support/);
  mac.beforeFacts = () => Promise.resolve();
  await life.look('work');
  clock.setTimer(1, () => late.reject(new XinuError('unsupported', 'no guest support')));
  await clock.advance(1);
  await old;
  assert.equal(life.state, 'off');
  assert.deepEqual(seen, ['work']);
});

test('lifecycle: late success and unsupported after close publish nothing', async () => {
  const { clock, mac, daemon } = lab();
  const life = daemon(() => assert.fail('published after close'));
  const late = Promise.withResolvers<void>();
  mac.beforeFacts = () => late.promise;
  const old = life.look('work');
  const unsupported = Promise.withResolvers<void>();
  mac.beforeFacts = () => unsupported.promise;
  const poll = assert.rejects(life.look('work'), /no guest support/);
  life.close();
  clock.setTimer(1, () => late.resolve());
  clock.setTimer(2, () => unsupported.reject(new XinuError('unsupported', 'no guest support')));
  await clock.advance(2);
  await Promise.all([old, poll]);
  assert.equal(life.facts, null);
});

test('lifecycle: two that ask at once get one start; it is ready only with a desktop and the relay', async () => {
  const x = lab();
  const [a, b] = await Promise.all([x.life.start('work'), x.life.start('work')]);
  assert.ok(a.ok && b.ok && a.attempt === b.attempt);
  for (const stage of ['started', 'hello', 'desktop'] as const) {
    x.mac.reach(stage);
    await x.clock.advance(1000);
    assert.equal(x.life.state, 'starting', stage);
  }
  x.mac.reach('ready');
  await x.clock.advance(1000);
  assert.equal(x.life.state, 'awake');
  assert.deepEqual(await x.life.start('work'), a);
  assert.equal(x.mac.started, 1);
  assert.deepEqual([x.room.taken, x.proxy.issued], [1, 1]);
  assert.equal(x.room.needs[0]?.memoryBytes, 4.5 * 1024 ** 3);
  assert.equal(x.room.needs[0]?.volumeFreeBytes, 37 * GB);
});

test('lifecycle: Shut Down cancels every start waiting for a copy', async () => {
  const x = lab();
  await awake(x);
  await x.life.restart(true);
  const starts = [x.life.start('work'), x.life.start('work', true)];
  await x.life.stop({ owner: true, force: true });
  await x.clock.advance(SHUTDOWN_MS);
  assert.deepEqual((await Promise.all(starts)).map(code), ['superseded', 'superseded']);
  assert.equal(x.mac.started, 1);
  nothingLeft(x);
});

test('lifecycle: it rests ten minutes after the last lease and the last viewer, and gives its place back at its end', async () => {
  const x = lab();
  await awake(x);
  const [lease, viewer] = [x.life.hold(), x.life.hold()];
  await x.clock.advance(3 * IDLE_MS);
  lease();
  lease();
  await x.clock.advance(2 * IDLE_MS);
  assert.equal(x.life.state, 'awake', 'somebody still looks');
  viewer();
  await x.clock.advance(IDLE_MS - 1);
  assert.equal(x.life.state, 'awake');
  await x.clock.advance(1);
  assert.equal(x.life.state, 'stopping');
  assert.equal(x.room.taken, 1, 'it was asked to go, and has not gone');
  assert.equal(code(await x.life.start('work')), 'host_busy');
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  assert.equal(x.life.state, 'off');
  nothingLeft(x);
  assert.deepEqual(orders(x), ['start', 'stop']);
  // With the guest off nothing looks and nothing waits.
  assert.equal(x.clock.waiting, 0);
});

test('lifecycle: a guest that does not shut down is ended by force after a minute', async () => {
  const x = lab();
  await awake(x);
  x.mac.isStuck = true;
  await x.life.stop();
  await x.clock.advance(SHUTDOWN_MS - 1);
  assert.deepEqual(orders(x), ['start', 'stop']);
  await x.clock.advance(1001);
  assert.deepEqual(orders(x), ['start', 'stop', 'force']);
  nothingLeft(x);
});

test('lifecycle: at `tight` it goes at once when no act is in flight, else right after it', async () => {
  const idle = lab();
  await awake(idle);
  idle.life.hold();
  await idle.life.leave('memory');
  assert.deepEqual(orders(idle), ['start', 'stop']);

  const x = lab();
  await awake(x);
  const [first, second] = [x.life.act(), x.life.act()];
  assert.ok(first && second);
  await x.life.leave('memory');
  first();
  await x.clock.advance(5000);
  assert.deepEqual(orders(x), ['start'], 'one act is still in flight');
  assert.equal(x.life.act(), null, 'no new one begins');
  assert.equal(code(await x.life.start('work')), 'host_busy');
  second();
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  assert.deepEqual(orders(x), ['start', 'stop']);
  nothingLeft(x);
  assert.equal(x.kept.failures, 0);
});

test('lifecycle: it goes when its volume has less than 2 GB', async () => {
  const x = lab();
  await awake(x);
  x.life.hold();
  x.mac.volumeFree = 2 * GB;
  await x.clock.advance(10_000);
  assert.equal(x.life.state, 'awake');
  x.mac.volumeFree = 2 * GB - 1;
  await x.clock.advance(10_000);
  assert.equal(x.life.state, 'stopping');
});

test('lifecycle: while another installation on the host is at work it ends after the act in flight, and none begins', async () => {
  const x = lab();
  await awake(x);
  const act = x.life.act();
  x.mac.hostInUse = true;
  await x.clock.advance(10_000);
  assert.equal(x.life.state, 'awake', 'an act is under way');
  assert.equal(x.life.act(), null, 'and none begins after it');
  act?.();
  await x.clock.advance(1);
  assert.equal(x.life.state, 'stopping');
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  nothingLeft(x);
  x.mac.known = readyFacts({ hostInUse: true });
  assert.equal(code(await x.life.start('work')), 'host_busy');
  assert.equal((await x.life.precheck('work', 'start')).checks.find((c) => !c.ok)?.name, 'room');
  nothingLeft(x);
  x.mac.hostInUse = false;
  x.mac.known = readyFacts();
  await awake(x);
});

test('lifecycle: after a crash everything is given back, nothing starts by itself and no failure is counted', async () => {
  const x = lab();
  await awake(x);
  x.life.hold();
  x.mac.guest = null;
  await x.clock.advance(10_000);
  assert.equal(x.life.state, 'off');
  nothingLeft(x);
  await x.clock.advance(IDLE_MS);
  assert.deepEqual([x.mac.started, x.kept.failures], [1, 0]);
});

test('lifecycle: a guest that an earlier daemon left running is ended before a new one starts', async () => {
  const x = lab();
  const before = await awake(x);
  const next = Object.assign(x, { life: x.daemon() });
  x.clock.forget();
  // The clock was set back meanwhile, and still no attempt gets a number that was used.
  x.clock.set(-60_000);
  assert.equal(code(await next.life.start('work')), 'host_busy');
  assert.deepEqual(x.mac.orders.at(-1), `stop ${before}`);
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  assert.ok((await started(next)) > before);
  assert.equal(x.mac.started, 2);
});

test('start.lost_answer: when the answer is lost there is one process, and it is found', async () => {
  const x = lab();
  x.mac.startIs = 'lost';
  const attempt = await started(x);
  assert.deepEqual(await x.life.start('work'), { ok: true, attempt });
  x.mac.reach('ready');
  await x.clock.advance(1000);
  assert.equal(x.life.state, 'awake');
  assert.equal(x.mac.started, 1);
});

test('start.lost_answer: when the order never came, "there is none" means not yet, and after 180 seconds failed', async () => {
  const x = lab();
  x.mac.startIs = 'lost_before';
  await started(x);
  await x.clock.advance(READY_MS - 1);
  assert.deepEqual([x.life.state, x.kept.failures], ['starting', 0]);
  await x.clock.advance(1);
  assert.equal(x.kept.failures, 1);
  assert.deepEqual(orders(x), ['force']);
  await x.clock.advance(1000);
  nothingLeft(x);
});

test('start.no_desktop: a hello in time without a desktop fails, and three in a row leave it to the owner', async () => {
  const x = lab();
  for (let i = 1; i <= 3; i++) {
    await started(x);
    x.mac.reach('hello');
    await x.clock.advance(READY_MS + 1000);
    nothingLeft(x);
    assert.deepEqual([x.kept.failures, x.broken], [i, i === 3 ? 1 : 0]);
  }
  assert.equal(x.life.state, 'failed');
  assert.equal(code(await x.life.start('work')), 'tool_failed');
  assert.equal(x.mac.started, 3);
  // Also for the next daemon, until the owner has set it back.
  const next = Object.assign(x, { life: x.daemon() });
  assert.equal(code(await next.life.start('work')), 'tool_failed');
  next.life.repaired();
  await awake(next);
});

test('start.no_desktop: one that was ready ends the count, and a refusal, a Stop or a Pause is no failure', async () => {
  const x = lab();
  x.kept.failures = 2;
  x.room.refuses = 'host_busy';
  assert.equal(code(await x.life.start('work')), 'host_busy');
  x.room.refuses = null;
  x.mac.known = readyFacts({ place: 'closed' });
  assert.equal(code(await x.life.start('work')), 'unsupported');
  x.mac.known = readyFacts();
  for (const end of ['stop', 'pause'] as const) {
    await started(x);
    await x.life[end]();
    await x.clock.advance(SHUTS_DOWN_MS + 1000);
    nothingLeft(x);
  }
  assert.deepEqual([x.kept.failures, x.broken], [2, 0]);
  await awake(x);
  assert.equal(x.kept.failures, 0);
});

test('start.disabled: with the setting off nothing is asked for and nothing starts', async () => {
  const x = lab();
  x.mac.known = readyFacts({ isEnabled: false });
  assert.equal(code(await x.life.start('work')), 'policy_blocked');
  assert.deepEqual([x.room.needs.length, x.proxy.issued, x.mac.started], [0, 0, 0]);
});

test('create.reserved: what its volume has for it already is told with its place', async () => {
  const x = lab();
  const volume = { used: 0, free: 64 * GB, reserved: 64 * GB };
  const disk = { ...readyFacts().disk, liveHeld: 0, copies: [], volume, startDiskFree: 120 * GB };
  x.mac.known = readyFacts({ guestSpace: null, disk });
  assert.ok((await x.life.reserveForMaking('work', null)).ok);
  const [need] = x.room.needs;
  assert.deepEqual([need?.diskBytes, need?.keptBytes, need?.besideBytes], [54 * GB, 54 * GB, 9 * GB]);
});

test('create.reserves: making a guest takes a place too, and gives it back when its machine has ended', async () => {
  const x = lab();
  const empty = { ...readyFacts().disk, liveHeld: 0, copies: [], volume: { used: 0, free: 64 * GB } };
  x.mac.known = readyFacts({ guestSpace: null, disk: empty });
  const made = await x.life.reserveForMaking('work', null);
  assert.ok(made.ok);
  const [need] = x.room.needs;
  assert.deepEqual([need?.diskBytes, need?.besideBytes, need?.volumeFreeBytes], [54 * GB, 9 * GB, 64 * GB]);
  assert.equal(need?.keptBytes, 0);
  assert.deepEqual([x.room.taken, x.proxy.issued], [1, 0]);
  assert.equal(code(await x.life.start('work')), 'host_busy');
  assert.equal(code(await x.life.reserveForMaking('work', null)), 'host_busy');
  await x.clock.advance(5000);
  assert.equal(x.room.taken, 1, 'its machine has not begun');
  x.mac.guest = { attempt: made.attempt, stage: 'making', isStill: false };
  await x.clock.advance(2 * READY_MS);
  assert.equal(x.room.taken, 1, 'making takes longer than a start may');
  x.mac.guest = null;
  await x.clock.advance(1000);
  assert.deepEqual([x.room.taken, x.kept.failures], [0, 0]);

  const unused = await x.life.reserveForMaking('work', null);
  assert.ok(unused.ok);
  await x.clock.advance(READY_MS);
  assert.deepEqual(x.mac.orders, [`stop ${unused.attempt}`], 'no making begins in it later');
  await x.clock.advance(1000);
  assert.equal(x.room.taken, 0, 'a page that was closed keeps no place');
});

test('create.disk: a making is ended here only when the program that makes it let the volume fall under 1 GB', async () => {
  const x = lab();
  const empty = { ...readyFacts().disk, liveHeld: 0, copies: [], volume: { used: 0, free: 64 * GB } };
  x.mac.known = readyFacts({ guestSpace: null, disk: empty });
  const made = await x.life.reserveForMaking('work', null);
  assert.ok(made.ok);
  x.mac.guest = { attempt: made.attempt, stage: 'making', isStill: false };
  x.mac.volumeFree = 1 * GB;
  await x.clock.advance(5000);
  assert.deepEqual(x.mac.orders, []);
  x.mac.volumeFree = 1 * GB - 1;
  await x.clock.advance(1000);
  assert.deepEqual(orders(x), ['stop']);
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  nothingLeft(x);
});

test('lifecycle: one that is not ready any more takes no act, and is ended after a minute without its helper', async () => {
  const x = lab();
  await awake(x);
  x.mac.reach('started');
  await x.clock.advance(10_000);
  assert.deepEqual([x.life.state, x.life.act()], ['starting', null]);
  // Its helper was replaced, and speaks again.
  await x.clock.advance(BACK_MS - 2000);
  x.mac.reach('ready');
  await x.clock.advance(1000);
  assert.equal(x.life.state, 'awake');
  await x.clock.advance(BACK_MS);
  assert.deepEqual([x.life.state, orders(x), x.life.lastFault], ['awake', ['start'], null]);

  x.mac.reach('hello');
  await x.clock.advance(10_000);
  await x.clock.advance(BACK_MS - 1);
  assert.deepEqual(orders(x), ['start']);
  await x.clock.advance(1);
  assert.deepEqual(orders(x), ['start', 'force']);
  await x.clock.advance(1000);
  nothingLeft(x);
  assert.equal(x.kept.failures, 0, 'it had been ready');
  assert.match(x.life.lastFault ?? '', /helper did not come back/);
  await awake(x);
  assert.equal(x.life.lastFault, null);
});

test('lifecycle: without the signature it goes, however that came about', async () => {
  for (const isReady of [false, true]) {
    const x = lab();
    if (isReady) await awake(x);
    else await started(x);
    x.isEnabled = false;
    await x.clock.advance(isReady ? 10_000 : 1000);
    assert.deepEqual([x.life.state, orders(x)], ['stopping', ['start', 'stop']]);
    await x.clock.advance(SHUTS_DOWN_MS + 1000);
    nothingLeft(x);
  }
});

test('create.signed: nothing is asked for a choice that was not signed, or in a version that makes none', async () => {
  const x = lab();
  const empty = { ...readyFacts().disk, liveHeld: 0, copies: [], volume: { used: 0, free: 64 * GB } };
  const none = readyFacts({ guestSpace: null, disk: empty, readyMb: 4096 });
  x.mac.known = none;
  assert.equal(code(await x.life.reserveForMaking('work', null)), 'needs_approval');
  assert.equal(code(await x.life.reserveForMaking('work', 8192)), 'needs_approval');
  x.mac.known = { ...none, isEnabled: false };
  assert.equal(code(await x.life.reserveForMaking('work', 4096)), 'needs_approval');
  x.mac.known = { ...none, isMakingOpen: false };
  assert.equal(code(await x.life.reserveForMaking('work', 4096)), 'unsupported');
  assert.equal(x.room.needs.length, 0);
  x.mac.known = none;
  assert.ok((await x.life.reserveForMaking('work', 4096)).ok);
  assert.equal(
    x.room.needs[0]?.memoryBytes,
    4.5 * 1024 ** 3,
    'made with the smallest, whatever is kept ready',
  );
});

test('pause.no_lease: a guest that the owner started stands still at once, with no way out, and then shuts down', async () => {
  const x = lab();
  await awake(x);
  const { guest } = x.mac;
  x.isPaused = true;
  await x.life.pause();
  assert.equal(guest?.isStill, true);
  assert.deepEqual([...x.proxy.open], []);
  assert.equal(x.room.taken, 1);
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  nothingLeft(x);
  assert.deepEqual(orders(x), ['start', 'pause']);
  assert.equal(code(await x.life.start('work')), 'paused');
});

test('pause.slow_cancel: it waits for no run and no act', async () => {
  const x = lab();
  await awake(x);
  // A run holds on to both and does not let go.
  x.life.hold();
  assert.ok(x.life.act());
  const { guest } = x.mac;
  const from = x.clock.elapsed();
  await x.life.pause();
  assert.equal(guest?.isStill, true);
  assert.equal(x.clock.elapsed(), from, 'no time has passed');
});

test('pause.slow_cancel: a guest whose standstill nobody confirms within 2 seconds is ended by force', async () => {
  const x = lab();
  await awake(x);
  x.mac.pauseHangs = true;
  const paused = x.life.pause();
  assert.deepEqual([...x.proxy.open], [], 'the way out is closed before anybody answers');
  await x.clock.advance(PAUSE_MS - 1);
  assert.deepEqual(orders(x), ['start', 'pause']);
  await x.clock.advance(1);
  await paused;
  assert.deepEqual(orders(x), ['start', 'pause', 'force']);
  await x.clock.advance(1000);
  nothingLeft(x);
});

test('pause.while_starting: whatever a start waits for, a Pause in between leaves no guest', async () => {
  const x = lab();
  x.mac.beforeFacts = async () => {
    x.isPaused = true;
    await x.life.pause();
  };
  assert.equal(code(await x.life.start('work')), 'paused');
  assert.equal(x.mac.started, 0);
  nothingLeft(x);

  const y = lab();
  const issue = y.proxy.issue.bind(y.proxy);
  y.proxy.issue = async () => {
    const credential = await issue();
    await y.life.pause();
    return credential;
  };
  assert.equal(code(await y.life.start('work')), 'paused');
  assert.equal(y.mac.started, 0);
  nothingLeft(y);

  const z = lab();
  await started(z);
  await z.life.pause();
  assert.deepEqual(orders(z), ['start', 'pause']);
  await z.clock.advance(SHUTS_DOWN_MS + 1000);
  nothingLeft(z);
});

test('stop.late_hello: what an older attempt says changes nothing', async () => {
  const x = lab();
  const first = await awake(x);
  await x.life.stop();
  await x.clock.advance(SHUTS_DOWN_MS + 1000);
  const second = await started(x);
  assert.ok(second > first);
  x.mac.late.push({ attempt: first, stage: 'ready' }, { attempt: first, stage: 'off' });
  await x.clock.advance(2000);
  assert.deepEqual([x.life.state, x.room.taken, x.proxy.open.size], ['starting', 1, 1]);
  // And a hello after the word to stop brings it back to nobody.
  await x.life.stop();
  x.mac.reach('ready');
  await x.clock.advance(1000);
  assert.equal(x.life.state, 'stopping');
});

test('credential.lost_link: three looks without an answer close the way out; the place stays taken until it is gone', async () => {
  const x = lab();
  await awake(x);
  x.mac.isSilent = true;
  await x.clock.advance(20_000);
  assert.equal(x.proxy.open.size, 1);
  await x.clock.advance(10_000);
  assert.equal(x.proxy.open.size, 0);
  assert.equal(orders(x).at(-1), 'force');
  await x.clock.advance(30_000);
  assert.equal(x.room.taken, 1);
  x.mac.isSilent = false;
  await x.clock.advance(1000);
  nothingLeft(x);
});

test('never_elsewhere: who asks for a Mac that cannot be had gets the reason, and nothing is started anywhere', async () => {
  const x = lab();
  const tries: [string, () => void][] = [
    ['not_found', () => (x.mac.known = readyFacts({ guestSpace: null }))],
    ['policy_blocked', () => (x.mac.known = readyFacts({ guestSpace: 'personal' }))],
    ['disk_low', () => (x.mac.known = readyFacts({ disk: { ...readyFacts().disk, startDiskFree: 0 } }))],
    ['host_busy', () => (x.room.refuses = 'host_busy')],
    ['tool_failed', () => (x.proxy.isUp = false)],
    ['tool_failed', () => (x.mac.startIs = 'refused')],
    ['tool_failed', () => (x.mac.beforeFacts = () => Promise.reject(new Error('gone')))],
    ['tool_failed', () => (x.kept.failures = 3)],
  ];
  for (const [expected, set] of tries) {
    Object.assign(x.mac, { known: readyFacts(), startIs: 'answered', beforeFacts: () => Promise.resolve() });
    Object.assign(x.room, { refuses: null });
    x.proxy.isUp = true;
    x.kept.failures = 0;
    set();
    const answer = await x.life.start('work');
    assert.ok(!answer.ok && answer.why.length > 0, expected);
    assert.equal(answer.code, expected, answer.why);
    assert.deepEqual(x.mac.orders, []);
    nothingLeft(x);
    assert.equal(x.clock.waiting, 0);
  }
});

test('never_elsewhere: while the Mac works for one space, another one is refused', async () => {
  const x = lab();
  await awake(x);
  assert.equal(code(await x.life.start('personal')), 'policy_blocked');
});

test('hosted_none: on the Mac of another person every call is refused and there is no Mac', async () => {
  const x = lab();
  x.mac.known = readyFacts({ role: 'hosted', guestSpace: null });
  for (const op of ['create', 'start'] as const) {
    const table = await x.life.precheck('work', op);
    assert.equal(table.checks.find((c) => !c.ok)?.code, 'unsupported');
  }
  assert.equal(code(await x.life.start('work')), 'unsupported');
  assert.equal(code(await x.life.reserveForMaking('work', null)), 'unsupported');
  assert.equal(x.life.act(), null);
  assert.equal(x.life.state, 'not_configured');
  assert.deepEqual([x.room.needs.length, x.mac.orders.length], [0, 0]);
});

test('precheck_table: looking takes no place for longer than the look, and starts nothing', async () => {
  const x = lab();
  const good = await x.life.precheck('work', 'start');
  assert.ok(good.ok, JSON.stringify(good));
  x.room.refuses = 'host_busy';
  x.proxy.isUp = false;
  const bad = await x.life.precheck('work', 'start');
  assert.deepEqual(
    bad.checks.filter((c) => !c.ok).map((c) => c.name),
    ['room', 'link'],
  );
  assert.deepEqual(x.mac.orders, []);
  nothingLeft(x);
});

test('lifecycle: an act holds up the ten minutes, and they begin anew at its end', async () => {
  const x = lab();
  await awake(x);
  await x.clock.advance(IDLE_MS - 1000);
  const [first, second] = [x.life.act(), x.life.act()];
  assert.ok(first && second);
  await x.clock.advance(2 * IDLE_MS);
  first();
  await x.clock.advance(IDLE_MS);
  assert.equal(x.life.state, 'awake');
  second();
  await x.clock.advance(IDLE_MS - 1);
  assert.equal(x.life.state, 'awake');
  await x.clock.advance(1);
  assert.equal(x.life.state, 'stopping');
});
