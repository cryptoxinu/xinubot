import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Described, HouseEvent } from '@xinu/proto/house';
import { type SimulatedHouse, simulatedHouse } from '../../../fakes/house/index.ts';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { HOUSE, houseHost } from '../../src/helper/house-host.ts';
import { Keeper } from '../../src/house/keeper.ts';
import { xinuHost } from '../../src/house/module.ts';
import { sayHome } from '../../src/house/local/home-news.ts';
import { linesOf } from '../../src/house/lines.ts';
import { FABRIC_SECRET, type HostSide } from '../../src/house/ports.ts';
import { onEnd } from '../support/on-end.ts';
import { until } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { lines, secrets } from './support/program.ts';
import { type NetworkMark, XinuHost } from './support/xinu-host.ts';

const markOf = (letter: string): NetworkMark => ({ mark: letter.repeat(43), link: 'wifi', since: 1 });
const HOME = markOf('h');

/** The daemon's side as it ships, and a stand-in for Xinu Host that starts the real program for it. */
async function host(t: TestContext): Promise<{
  home: SimulatedHouse;
  xinu: XinuHost;
  side: HostSide;
  store: ReturnType<typeof secrets>;
  door: string;
}> {
  const root = tempRoot(t);
  const [run, dir] = [join(root, 'run'), join(root, 'house')];
  for (const folder of [run, dir]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const home = await simulatedHouse();
  onEnd(t, () => home.close());
  const store = secrets();
  const xinu = new XinuHost(t, { run, dir, hub: home.hub.port, secrets: store });
  const log = lines();
  return {
    ...{ home, xinu, store, door: join(run, HOUSE) },
    side: houseHost({ client: xinu.client, run, log: () => log }),
  };
}

test('house.host: start, fall, another network and stop of the program over the socket of the run folder lose nothing', async (t) => {
  const { home, xinu, side, store, door } = await host(t);
  const [ups, events, downs]: [Described[], HouseEvent[], string[]] = [[], [], []];
  let isOurs = false;
  xinu.mark = HOME;
  const log = lines();
  const keeper = new Keeper({
    ...{ host: side, clock: systemClock, log: () => log },
    ...{ marks: () => [HOME.mark], hasHome: () => true, hasDevices: () => isOurs },
    onSeen: () => undefined,
    onUp: (all) => void ups.push(all),
    onEvent: (e) => void events.push(e),
    onDown: (why) => void downs.push(why),
    onMoved: () => undefined,
    onOther: () => undefined,
  });
  onEnd(t, () => keeper.end());
  // What is heard is of the program that runs now.
  xinu.before = () => Promise.resolve(void (events.length = 0));
  await keeper.begin();
  assert.equal(xinu.programs.length, 0, 'nothing is ours, so nothing runs');

  const lamp = await home.lamp('Desk lamp');
  const paired = await keeper.using(async (c) => {
    const answer = await c.ask('pair', { proof: { code: lamp.code } }, 60_000);
    isOurs = true;
    return answer;
  });
  const [device] = paired.devices;
  const part = device?.parts[0]?.id;
  assert.ok(device !== undefined && part !== undefined);
  assert.deepEqual([...store.held.keys()], [FABRIC_SECRET]);
  assert.equal(existsSync(door), false, 'the way in is there for a start only');
  /** Once more all of it: the same device, not added again, that does what it is told and tells what is done to it. */
  const isWhole = async (nth: number): Promise<void> => {
    await until(() => ups.length === nth, `the start ${nth}`);
    const up = ups[nth - 1];
    // What a kill left half written it asks the device for, and names it when it knows it whole again.
    const known = () => [
      ...(up?.paired ?? []),
      ...events.flatMap((e) => (e.event === 'paired' ? [e.paired] : [])),
    ];
    await until(() => known().length > 0, 'the device is known');
    assert.deepEqual(new Set(known().flatMap((p) => p.devices.map((d) => d.id))), new Set([device.id]));
    const reaches = () => [
      ...(up?.reach ?? []),
      ...events.flatMap((e) => (e.event === 'reach' ? [e.reach] : [])),
    ];
    await until(() => reaches().some((r) => r.device === device.id && r.state === 'ok'), 'it is reached');
    assert.equal(lamp.controllers, 1);
    const act = (value: string) =>
      keeper.client.ask('act', { part, ability: 'power', value, deadlineMs: 10_000 }, 15_000);
    assert.equal(keeper.reach, 'here');
    assert.equal((await act('on')).result, 'confirmed');
    assert.equal(lamp.is('onOff')['onOff'], true);
    events.length = 0;
    await lamp.set('onOff', { onOff: false });
    await until(
      () => events.some((e) => e.event === 'state' && e.state.part === part && e.state.value === 'off'),
      'its switch is heard',
    );
  };
  // The first one held nothing yet when it came up.
  assert.deepEqual(ups[0]?.paired, []);
  ups.length = 0;

  xinu.running?.kill('SIGKILL');
  await until(() => downs.at(-1) === 'lost', 'the fall is seen');
  assert.throws(() => keeper.client, /not running/);
  await isWhole(1);
  assert.equal(xinu.programs.length, 2);

  xinu.moveTo(markOf('o'));
  await until(() => xinu.running === undefined, 'nothing runs in another network');
  assert.deepEqual([keeper.place, downs.at(-1)], ['away', 'away']);
  xinu.moveTo(null);
  assert.equal(keeper.place, 'away');
  xinu.moveTo(HOME);
  await isWhole(2);
  assert.equal(xinu.programs.length, 3);

  await keeper.end();
  assert.equal(xinu.running, undefined);
  assert.equal(xinu.programs.at(-1)?.exitCode, 0, 'it had the time to end by itself');
  assert.equal(existsSync(door), false);
});

test('house.host: only the one that says the word gets in, and only this account can come', async (t) => {
  const { xinu, side, door } = await host(t);
  xinu.mark = HOME;
  const strangers: Promise<void>[] = [];
  xinu.before = async (path) => {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    for (const said of [`${'x'.repeat(43)}\n`, 'x'.repeat(200), '\n', '']) {
      const c = createConnection(path);
      strangers.push(new Promise((resolve) => c.once('close', () => resolve())));
      c.on('error', () => undefined).resume();
      await new Promise<void>((resolve) => c.once('connect', resolve));
      c.write(said);
    }
  };
  const channel = await side.start(HOME.mark);
  await Promise.all(strangers);
  assert.equal(existsSync(door), false);
  const first = await new Promise<string>((resolve) => linesOf(channel.stream, resolve));
  assert.match(first, /"event":/, 'the program itself is at the other end');
  const ended = new Promise<void>((resolve) => channel.onEnd(resolve));
  await side.stop();
  await ended;
  assert.equal(xinu.running, undefined);
});

test('house.host: a start that is refused, or given up, leaves no way in and no program', async (t) => {
  const { xinu, side, door } = await host(t);
  xinu.mark = HOME;
  xinu.refuses = new XinuError('unsupported', 'this build cannot start the house');
  await assert.rejects(side.start(HOME.mark), /cannot start the house/);
  assert.equal(existsSync(door), false);
  xinu.refuses = null;
  await assert.rejects(side.start(markOf('o').mark), { code: 'conflict' });
  assert.deepEqual([existsSync(door), xinu.programs.length], [false, 0]);
  // The previous call was also house.start. Wait for this one to reach the host.
  const asked = Promise.withResolvers<string>();
  const waits = Promise.withResolvers<void>();
  xinu.before = (path) => {
    asked.resolve(path);
    return waits.promise;
  };
  const start = side.start(HOME.mark);
  const refused = assert.rejects(start, /given up/);
  assert.equal(await asked.promise, door);
  assert.equal(existsSync(door), true);
  await side.stop();
  await refused;
  assert.equal(existsSync(door), false);
  // It comes after all, and finds nobody.
  waits.resolve();
  assert.ok(xinu.lastStart);
  await assert.rejects(xinu.lastStart, { code: 'ENOENT' });
  assert.equal(xinu.programs.length, 0);
});

test('house.host: the started daemon asks Xinu Host for the network, and hears when it is another one', async (t) => {
  const d = await wholeDaemon(t, []);
  const side = d.host.port('houseHost');
  assert.equal(await side.mark(), null);
  d.mac.network = HOME;
  assert.deepEqual(await side.mark(), HOME);
  const heard: unknown[] = [];
  side.onMark((m) => void heard.push(m));
  await d.mac.call('daemon.network_moved', { mark: markOf('o') });
  await d.mac.call('daemon.network_moved', {});
  await d.mac.call('daemon.network_moved', { unknown: true });
  assert.deepEqual(heard, [markOf('o'), null, 'unknown']);
  await d.mac.call('daemon.network_moved', { discoveryOff: true });
  assert.equal(side.discoveryOff?.(), true);
  await d.mac.call('daemon.network_moved', {});
  assert.equal(side.discoveryOff?.(), false);
});

test('house.host: Xinu Host starts nothing, so macOS asks nothing, before the owner has a home and wants something of it', async (t) => {
  const { xinu, side, door } = await host(t);
  xinu.mark = HOME;
  let marks: string[] = [];
  const log = lines();
  const keeper = new Keeper({
    ...{ host: side, clock: systemClock, log: () => log },
    ...{ marks: () => marks, hasHome: () => marks.length > 0, hasDevices: () => false },
    onSeen: () => undefined,
    ...{ onUp: () => undefined, onEvent: () => undefined, onDown: () => undefined },
    ...{ onOther: () => undefined, onMoved: () => undefined },
  });
  onEnd(t, () => keeper.end());
  const isQuiet = async (): Promise<void> => {
    await keeper.settle();
    assert.deepEqual(new Set(xinu.calls), new Set(['system.network_mark']));
    assert.deepEqual([xinu.programs.length, existsSync(door)], [0, false]);
  };
  await keeper.begin();
  await isQuiet();
  // Neither a search nor another network does it while no network was called home.
  await assert.rejects(
    keeper.using(() => Promise.resolve()),
    { code: 'house_not_home' },
  );
  keeper.search(60_000);
  await isQuiet();
  xinu.moveTo(markOf('o'));
  await isQuiet();
  // He has said that it is his home, but the server stands in another one.
  marks = [HOME.mark];
  await isQuiet();
  // At home and with the search that he opened, and only now.
  xinu.moveTo(HOME);
  await keeper.settle();
  assert.equal(xinu.programs.length, 1);
});

test('house.host: without a home the program of a release opens nothing and says nothing, and with an address that is not there it ends', async (t) => {
  const { xinu, side } = await host(t);
  xinu.mark = HOME;
  xinu.home = null;
  const channel = await side.start(HOME.mark);
  const said: string[] = [];
  linesOf(channel.stream, (line) => void said.push(line));
  let isOver = false;
  channel.onEnd(() => (isOver = true));
  // What the daemon says does not count: there it is no word of the house at all.
  const home = {
    ...{ interface: 'en0', v4: null, v6: 'fe80::9%en0', prefixes: [], routes: [], own: [] },
    until: Date.now() + 40_000,
  };
  channel.stream.write(`${JSON.stringify({ home })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.deepEqual([said, isOver], [[], false]);
  // An address of documentation is none of this computer. The daemon starts the program again, when it has another.
  assert.ok(xinu.own !== null);
  sayHome(xinu.own, { ...home, v4: '192.168.255.254', until: Date.now() + 40_000 });
  await until(() => isOver, 'its end');
});

test('house.host: the house of a release asks the Xinu Host that the daemon has, and without one it is nowhere', async (t) => {
  const { xinu, side } = await host(t);
  xinu.mark = HOME;
  const found = xinuHost({ extend: (k, fn) => void (k === 'houseHost' && fn(side as never)) });
  assert.deepEqual(await found.mark(), HOME);
  const none = xinuHost({ extend: () => undefined });
  assert.equal(await none.mark(), null);
  await assert.rejects(none.start(HOME.mark), /nothing here can start/);
});

test('house.host: without an answer of Xinu Host no network is known, and the daemon goes on', async (t) => {
  const log = lines();
  const side = houseHost({
    client: { handle: () => undefined, call: () => Promise.reject(new XinuError('timeout', 'late')) },
    ...{ run: tempRoot(t), log: () => log },
  });
  assert.equal(await side.mark(), 'unknown');
  assert.equal(log.said.length, 1);
});

test('house.host: Xinu Host asks macOS for every kind of announcement that the house listens for, and says why', () => {
  const at = (path: string): string => readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
  const plist = at('apps/mac/Config/Info.plist');
  const listed = /<key>NSBonjourServices<\/key>\s*<array>(.*?)<\/array>/s.exec(plist)?.[1] ?? '';
  const signs = JSON.parse(at('daemon/src/house/signs.json')) as { bonjour: string }[];
  assert.deepEqual(
    [...listed.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]),
    // The first one is the link's own sign, by which a device at home finds this Mac (R-717).
    ['_xinu-link._udp', ...signs.map((s) => s.bonjour)],
  );
  // One text for both that need it: the link with his devices, and the house (R-359, R-462).
  const why = /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>(.*?)<\/string>/.exec(plist)?.[1] ?? '';
  for (const part of [/reach this Mac directly/, /things in your home/, /before you have said/, /relay/])
    assert.match(why, part);
});

test('house.host: a network that is told of before anybody listens is not lost', async (t) => {
  const { xinu, side } = await host(t);
  xinu.moveTo(HOME);
  const seen: unknown[] = [];
  side.onMark((m) => void seen.push(m));
  assert.deepEqual(seen, [HOME]);
});
