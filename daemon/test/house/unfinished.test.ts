import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Paired } from '@xinu/proto/house';
import { systemClock } from '../../src/clock.ts';
import { MatterStorage } from '../../src/house/local/matter/storage.ts';
import { FABRIC_SECRET } from '../../src/house/ports.ts';
import type { Clock } from '../../src/ports.ts';
import { codeIs, tempRoot } from '../support/temp-store.ts';
import { BRIDGE, FABRIC, type FakeDriver, HUB, dev, fakeHouse, prt } from './support/fake-house.ts';
import { runningHouse, secrets } from './support/program.ts';

// R-634: the daemon, the program and its keys agree on who belongs to the house, wherever something broke off.

const LOST = 'house.link.lost';
const light = (name: string) => ({ name, kind: 'light', told: { power: 'on' } }) as const;
const two = (d: FakeDriver): unknown => d.has(1, light('One')).has(2, light('Two'));
const never = (): Promise<void> => new Promise(() => undefined);
type House = Awaited<ReturnType<typeof fakeHouse>>;
const doing = (h: House) =>
  h.store
    .readTx((r) => r.prepare('SELECT kind, ref FROM house_doing').all([]))
    .map((d) => [d['kind'], d['ref']]);
const names = (h: House): string[] => h.view().parts.map((p) => p.name);
/** Adds the device to the fake house and tells what the program answers of it. */
const adds = (h: House, n: number, name: string) => (): Paired => {
  h.driver.has(n, light(name));
  const all = h.driver.of(FABRIC);
  assert.ok(all !== undefined);
  return { ...all, devices: all.devices.filter((d) => d.id === dev(n)) };
};

/** The five seconds until the next try, and nothing else, go by at once. */
const SOON: Clock = {
  now: () => systemClock.now(),
  elapsed: () => systemClock.elapsed(),
  setTimer: (ms, fn) => systemClock.setTimer(ms === 5_000 ? 500 : ms, fn),
};

test('house.unfinished: a removal without an answer takes no row, and is done by itself at the next start', async (t) => {
  const h = await fakeHouse(t, { named: true, has: two });
  h.hasThread();
  h.driver.hold = never;
  const leaving = h.house.leave(dev(1));
  const said = assert.rejects(leaving, (e) => codeIs('house_no_answer')(e) && /try it again/.test(String(e)));
  await h.clock.advance(12_100);
  await said;
  assert.deepEqual([names(h), doing(h)], [['One', 'Two'], [['remove', dev(1)]]]);
  h.driver.hold = null;
  h.host.dies();
  await h.clock.advance(5_000);
  assert.deepEqual([names(h), doing(h)], [['Two'], []]);
  assert.equal(h.driver.parts.has(prt(1)), false);
  assert.deepEqual(h.said(), ['One is removed now.']);
});

test('house.unfinished: a program that ends while it removes the last device is asked again, and the house is empty then', async (t) => {
  const h = await fakeHouse(t, { has: (d) => d.has(1, light('One')) });
  h.driver.hold = never;
  const leaving = assert.rejects(h.house.leave(dev(1)), codeIs('house_no_answer'));
  await h.clock.advance(10);
  h.driver.hold = null;
  h.host.dies();
  await leaving;
  await h.clock.advance(5_000);
  assert.deepEqual([names(h), doing(h), h.driver.parts.size], [[], [], 0]);
  assert.deepEqual(h.driver.lasts, [true, true]);
});

test('house.unfinished: an adding that broke off is told once it is known how it ended', async (t) => {
  for (const isAdded of [true, false])
    await t.test(isAdded ? 'added' : 'not added', async (own) => {
      const h = await fakeHouse(own, { has: (d) => d.has(1, light('One')) });
      h.hasThread();
      h.driver.codes.set('111', () => {
        if (isAdded) adds(h, 2, 'New')();
        h.host.dies();
        throw new Error('nobody hears this');
      });
      const { state, words } = await h.house.pair({ code: '111' });
      assert.deepEqual([state, /lost sight/.test(words)], ['failed', true], words);
      assert.deepEqual(doing(h), [['add', null]]);
      // It cannot read yet what it keeps, so it does not say that there is nothing.
      h.driver.isUnread = true;
      const parts = new Map(h.driver.parts);
      if (isAdded) h.driver.loses(2);
      await h.clock.advance(5_000);
      assert.deepEqual([doing(h), h.said()], [[['add', null]], []]);
      h.driver.isUnread = false;
      const back = parts.get(prt(2));
      if (back !== undefined) h.driver.has(2, back);
      h.driver.isAnew();
      await h.clock.advance(10);
      assert.deepEqual(doing(h), []);
      assert.deepEqual(names(h), isAdded ? ['One', 'New'] : ['One']);
      assert.match(h.said().join(), isAdded ? /was added after all/ : /was not added/);
    });
});

test('house.unfinished: "Remove the house" has the program forget all, whatever the rows know of it', async (t) => {
  for (const known of [0, 1])
    await t.test(`${known} of 2 devices known`, async (own) => {
      const h = await fakeHouse(own, { has: two });
      // A copy from before was restored: the rows went back in time, and what the program keeps did not.
      h.store.tx((x) => {
        for (const n of known === 0 ? [1, 2] : [2]) h.house.forget(x, dev(n));
        if (known === 0) x.prepare('DELETE FROM house_links').run([]);
      });
      assert.deepEqual(await h.house.removeAll(), { unanswered: 0 });
      assert.deepEqual([h.driver.parts.size, names(h), doing(h)], [0, [], []]);
    });
});

test('house.unfinished: a removal of the house without an answer goes on by itself, and nothing comes back meanwhile', async (t) => {
  const h = await fakeHouse(t, { has: two });
  h.hasThread();
  h.driver.hold = never;
  const removing = assert.rejects(h.house.removeAll(), codeIs('house_no_answer'));
  await h.clock.advance(30_100);
  await removing;
  assert.deepEqual([names(h).length, doing(h)], [2, [['forget', null]]]);
  h.driver.hold = null;
  h.host.dies();
  await h.clock.advance(5_000);
  assert.deepEqual([h.driver.parts.size, names(h), doing(h)], [0, [], []]);
  assert.match(h.said().join(), /is removed now, with all its keys/);
});

test('house.unfinished: with no home the rows go at once, and the keys as soon as there is one', async (t) => {
  const h = await fakeHouse(t, { has: two });
  h.store.tx((x) => x.prepare('DELETE FROM house').run([]));
  assert.deepEqual(await h.house.removeAll(), { unanswered: 0, hasKeys: true });
  assert.deepEqual([names(h), doing(h), h.driver.parts.size], [[], [['forget', 'keys']], 2]);
  h.store.tx((x) => h.house.confirm(x, 'home'));
  h.host.dies();
  await h.clock.advance(5_000);
  assert.deepEqual([names(h), doing(h), h.driver.parts.size], [[], [], 0]);
  assert.equal(
    h.store.readTx((r) => r.prepare('SELECT 1 FROM house').all([])).length,
    1,
    'his new home stays',
  );
});

test('house.unfinished: removal cannot erase a pairing before its late answer is recorded', async (t) => {
  const h = await fakeHouse(t, { has: two });
  const entered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  h.driver.pair = async () => {
    entered.resolve();
    await answer.promise;
    return adds(h, 3, 'New')();
  };
  const pairing = h.house.pair({ code: '111' });
  await entered.promise;
  await assert.rejects(h.house.removeAll(), codeIs('conflict'));
  assert.deepEqual(doing(h), [['add', null]]);
  answer.resolve();
  assert.equal((await pairing).state, 'added');
  assert.deepEqual(await h.house.removeAll(), { unanswered: 0 });
  assert.deepEqual([h.driver.parts.size, names(h), doing(h)], [0, [], []]);
});

test('house.unfinished: pairing cannot start during a whole-house removal', async (t) => {
  const h = await fakeHouse(t, { has: two });
  const entered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  h.driver.hold = () => {
    entered.resolve();
    return answer.promise;
  };
  h.driver.codes.set('111', adds(h, 3, 'New'));
  const removing = h.house.removeAll();
  await entered.promise;
  assert.equal((await h.house.pair({ code: '111' })).state, 'failed');
  assert.deepEqual(h.driver.asked, ['forget']);
  answer.resolve();
  await removing;
  assert.deepEqual([h.driver.parts.size, names(h), doing(h)], [0, [], []]);
});

test('house.unfinished: a failed recovery blocks pairing until the keys are gone', async (t) => {
  const h = await fakeHouse(t, { confirmed: false });
  assert.deepEqual(await h.house.removeAll(), { unanswered: 0, hasKeys: true });
  h.driver.hold = () => Promise.reject(new Error('could not remove keys'));
  h.driver.codes.set('111', adds(h, 1, 'New'));
  h.store.tx((x) => h.house.confirm(x, 'home'));
  assert.equal((await h.house.pair({ code: '111' })).state, 'failed');
  assert.deepEqual(h.driver.asked, ['forget']);
  assert.deepEqual(doing(h), [['forget', 'keys']]);
  h.driver.hold = null;
  await h.house.keeper.again();
  assert.equal((await h.house.pair({ code: '111' })).state, 'added');
  assert.deepEqual(h.driver.asked, ['forget', 'forget', 'pair']);
  assert.deepEqual(doing(h), []);
});

test('house.unfinished: a bridge with nothing behind it is one of the house', async (t) => {
  const h = await fakeHouse(t, {
    has(d) {
      d.has(1, light('One'));
      d.links.set(BRIDGE, { link: HUB, devices: new Set() });
    },
  });
  assert.deepEqual(await h.house.leave(dev(1)), { answered: true });
  h.store.tx((x) => h.house.forget(x, dev(1)));
  assert.deepEqual(h.driver.lasts, [false], 'with the last one all keys would go');
  await h.clock.advance(1_000);
  h.host.dies();
  await h.clock.advance(5_000);
  // It runs for the bridge alone, and hears of what is put behind it.
  h.driver.has(2, light('Two'), HUB);
  h.driver.says(BRIDGE);
  await h.clock.advance(1);
  assert.deepEqual(names(h), ['Two']);
});

test('house.unfinished: a bridge of which only a part was heard takes no name and no place in a group', async (t) => {
  const h = await fakeHouse(t, { has: (d) => d.has(1, light('One'), HUB).has(2, light('Two'), HUB) });
  h.store.tx((x) => {
    h.house.edits.alias(x, 'the big one', prt(2));
    h.house.edits.group(x, 'Evening', [prt(1), prt(2)]);
  });
  const known = () =>
    h.store.readTx((r) => [
      r.prepare('SELECT alias FROM house_names').all([]).length,
      (JSON.parse(String(r.prepare('SELECT members FROM house_groups').get([])?.['members'])) as unknown[])
        .length,
    ]);
  const [before, part] = [known(), h.driver.parts.get(prt(2))];
  assert.ok(part !== undefined);
  h.driver.loses(2);
  h.driver.partial.add(BRIDGE);
  h.driver.says(BRIDGE);
  await h.clock.advance(1);
  assert.deepEqual([names(h), h.part(2)?.reach, known()], [['One', 'Two'], 'no_answer', before]);
  // Once all of it was heard, what is not there has gone.
  h.driver.partial.clear();
  h.driver.says(BRIDGE);
  await h.clock.advance(1);
  assert.deepEqual(names(h), ['One']);
});

test('house.unfinished: a device whose key cannot be kept is taken off again, alone or beside others', async (t) => {
  const r = await runningHouse(t);
  const store = r.secrets.secretStore;
  const refuse = (): void =>
    void (r.secrets.secretStore = () => Promise.reject(new Error('the Keychain says no')));
  const [a, b, c] = [await r.house.lamp('One'), await r.house.lamp('Two'), await r.house.lamp('Three')];
  refuse();
  await assert.rejects(r.ask('pair', { proof: { code: a.code } }));
  assert.equal(a.controllers, 0);
  assert.deepEqual((await r.ask('describe', {})).paired, []);
  r.secrets.secretStore = store;
  await r.ask('pair', { proof: { code: c.code } });
  // A second device brings no new key, but the file that says who it is cannot be written.
  const inTheWay = join(r.dir, 'matter.json.new');
  mkdirSync(inTheWay);
  await assert.rejects(r.ask('pair', { proof: { code: b.code } }));
  rmdirSync(inTheWay);
  await r.restart();
  assert.deepEqual(
    [a, b, c].map((x) => x.controllers),
    [0, 0, 1],
  );
  assert.equal((await r.ask('describe', {})).paired.length, 1);
});

test('house.unfinished: when one of the keys does not go, the next start takes it', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  r.secrets.held.set(LOST, Buffer.from('of a house before'));
  const store = r.secrets.secretStore;
  r.secrets.secretStore = (name, value) =>
    name === LOST ? Promise.reject(new Error('the Keychain says no')) : store(name, value);
  await assert.rejects(r.ask('unpair', { ref: devices[0]?.id ?? '', last: true }));
  assert.ok((r.secrets.held.get(LOST)?.byteLength ?? 0) > 0);
  r.secrets.secretStore = store;
  await r.restart();
  assert.deepEqual(
    [FABRIC_SECRET, LOST].map((name) => r.secrets.held.get(name)?.byteLength),
    [0, 0],
  );
  assert.deepEqual(readdirSync(r.dir), []);
  assert.deepEqual((await r.ask('describe', {})).paired, []);
});

test('house.unfinished: the program forgets every device, and says how many did not answer', async (t) => {
  const r = await runningHouse(t);
  const [a, b] = [await r.house.lamp('One'), await r.house.lamp('Two')];
  for (const { code } of [a, b]) await r.ask('pair', { proof: { code } });
  b.manners.isOff = true;
  assert.deepEqual(await r.ask('forget', {}), { unanswered: 1 });
  assert.equal(a.controllers, 0);
  assert.deepEqual((await r.ask('describe', {})).paired, []);
  assert.equal(r.secrets.held.get(FABRIC_SECRET)?.byteLength, 0);
  assert.deepEqual(readdirSync(r.dir), []);
});

test('house.unfinished: a start that cannot read the key comes right by itself, and nobody has to ask for anything', async (t) => {
  const r = await runningHouse(t, { clock: SOON });
  const lamp = await r.house.lamp('Lamp');
  await r.ask('pair', { proof: { code: lamp.code } });
  const read = r.secrets.secretRead;
  await r.restart(() => {
    r.secrets.secretRead = () => {
      r.secrets.secretRead = read;
      return Promise.reject(new Error('the Keychain is locked'));
    };
  });
  const first = await r.ask('describe', {});
  assert.deepEqual([first.paired, first.isUnread], [[], true]);
  await r.event('anew');
  const { paired, isUnread } = await r.ask('describe', {});
  assert.deepEqual([paired.length, isUnread], [1, undefined]);
  await r.event('reach', (e) => e.reach.state === 'ok');
});

test('house.unfinished: a start of Matter that fails comes right by itself, with every device', async (t) => {
  let isBroken = false;
  const r = await runningHouse(t, {
    clock: SOON,
    dialer: (d) => ({
      ...d,
      udp: (to, o) => (isBroken && to === 'home' ? Promise.reject(new Error('no socket')) : d.udp(to, o)),
    }),
  });
  const lamps = [await r.house.lamp('One'), await r.house.lamp('Two')];
  for (const { code } of lamps) await r.ask('pair', { proof: { code } });
  await r.restart(() => {
    isBroken = true;
  });
  assert.equal((await r.ask('describe', {})).isUnread, true);
  isBroken = false;
  await r.event('anew');
  const { paired, isUnread } = await r.ask('describe', {});
  assert.deepEqual([paired.length, isUnread], [2, undefined]);
});

test('house.unfinished: only what is known to be no key lies in the file', async (t) => {
  const held = secrets();
  const dir = tempRoot(t);
  const storage = await MatterStorage.open({ dir, secrets: held, clock: systemClock });
  const space = storage.space('controller');
  space.set(['nodes', 'peer1', 'endpoints', '1', '6'], 'onOff', 'plain-one');
  // What the library agrees on with a device that sleeps long, and what a later one may add.
  space.set(['nodes', 'peer1', 'icdClient'], { key: 'secret-one', pendingKey: 'secret-two' });
  space.set(['nodes', 'peer1', 'endpoints', '0', 'icdClient'], 'key', 'secret-three');
  space.set(['nodes', 'peer1', 'somethingNew'], 'x', 'secret-four');
  await storage.keep();
  const file = readFileSync(join(dir, 'matter.json'), 'utf8');
  const keys = Buffer.from(held.held.get(FABRIC_SECRET) ?? []).toString();
  assert.match(file, /plain-one/);
  assert.doesNotMatch(file, /secret-/);
  for (const word of ['one', 'two', 'three', 'four']) assert.ok(keys.includes(`secret-${word}`), word);
  await storage.drop();
});
