import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TABLES_OUT } from '../../src/backup/set.ts';
import { hostState } from '../../src/host/state.ts';
import { ASKS_MS } from '../../src/house/home-network.ts';
import { readHouse } from '../../src/house/rows.ts';
import { onEnd } from '../support/on-end.ts';
import { codeIs } from '../support/temp-store.ts';
import { type FakeDriver, fakeHouse } from './support/fake-house.ts';

// Which network is the owner's home, said once for each (R-464), and the one that nothing tells from another (R-628, 9).

const lamp = (d: FakeDriver): unknown =>
  d.has(1, { name: 'Big lamp', kind: 'light', told: { power: 'off' } });

type Lab = Awaited<ReturnType<typeof fakeHouse>>;
const says = (h: Lab, mark: string, passing?: boolean): void =>
  h.store.tx((t) => h.house.isHome(t, { mark, ...(passing === undefined ? {} : { passing }) }));
const no = (h: Lab, mark: string): void => h.store.tx((t) => h.house.isNoHome(t, mark));
const goes = async (h: Lab, to: string | null, passing = false): Promise<void> => {
  h.host.moves(to, passing);
  await h.house.keeper.settle();
};
/** Where it is, what is asked about it, and whether anything runs. */
const now = (h: Lab): [string, string | undefined] => [h.view().place, h.view().network?.asks];
const lasting = (h: Lab): string[] => h.store.readTx((r) => readHouse(r)?.marks ?? []);

test('house.network: nobody was asked yet, nothing runs, and a yes counts only for the network that was read of', async (t) => {
  const h = await fakeHouse(t, { confirmed: false });
  assert.deepEqual(now(h), ['unknown', 'first']);
  assert.deepEqual(h.view().network, { mark: 'home', link: 'wifi', since: h.clock.now(), asks: 'first' });
  assert.throws(() => says(h, 'cafe'), codeIs('conflict'));
  // They read that it is for this connection alone, or that it is not.
  assert.throws(() => says(h, 'home', true), codeIs('conflict'));
  await goes(h, null);
  assert.equal(h.view().network, undefined);
  assert.throws(() => says(h, 'home'), codeIs('conflict'));
  await goes(h, 'unknown');
  assert.throws(() => says(h, 'home'), codeIs('conflict'));
  assert.deepEqual([lasting(h), h.host.starts], [[], 0]);
  await goes(h, 'home');
  says(h, 'home');
  assert.deepEqual(now(h), ['here', undefined]);
  await h.house.find();
  assert.equal(h.host.starts, 1);
});

test('house.network: it is said since when the server is there, also from before it was first looked at', async (t) => {
  const h = await fakeHouse(t);
  const up = h.clock.now() - 3 * ASKS_MS;
  h.host.moves('cafe', false, up);
  await h.house.keeper.settle();
  assert.equal(h.view().network?.since, up);
  // The connection breaks and comes back: it is the same place.
  await goes(h, null);
  await h.clock.advance(3_600_000);
  await goes(h, 'cafe');
  assert.equal(h.view().network?.since, h.clock.now());
});

test('house.network: another network asks and does nothing, a no is asked once, and at home there is no question', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  const { starts } = h.host;
  await goes(h, 'cafe');
  assert.deepEqual(now(h), ['away', 'changed']);
  await assert.rejects(h.house.find(), codeIs('house_not_home'));
  no(h, 'cafe');
  assert.deepEqual(now(h), ['away', 'no'], 'a quiet way to say yes after all stays');
  for (const [at, is] of [
    ['home', ['here', undefined]],
    ['cafe', ['away', 'no']],
    ['hotel', ['away', 'changed']],
    ['cafe', ['away', 'no']],
  ] as const) {
    await goes(h, at);
    assert.deepEqual(now(h), is, at);
  }
  assert.equal(h.host.starts, starts + 1, 'only at home');
  says(h, 'cafe');
  assert.deepEqual(now(h), ['here', undefined], 'they have thought better of it');
});

test('house.network: a second router and a second access point are one yes each, and no one is asked about twice', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  const all = ['home', 'garden', 'new router', 'flat', 'a', 'b', 'c', 'd'];
  for (const at of all.slice(1)) {
    await goes(h, at);
    assert.deepEqual(now(h), ['away', 'changed'], at);
    says(h, at);
  }
  for (const at of [...all, ...all]) {
    await goes(h, at);
    assert.deepEqual(now(h), ['here', undefined], at);
  }
  // One more than anybody has: the oldest goes.
  await goes(h, 'e');
  says(h, 'e');
  assert.equal(lasting(h).length, 8);
  await goes(h, 'home');
  assert.deepEqual(now(h), ['away', 'changed']);
});

test('house.network.passing: a new passing home takes the place of the last one and never of one that lasts', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  for (const at of ['p1', 'p2']) {
    await goes(h, at, true);
    assert.deepEqual([...now(h), h.view().network?.passing], ['away', 'changed', true]);
    says(h, at, true);
    assert.deepEqual(now(h), ['here', undefined]);
    assert.equal(h.store.readTx((r) => hostState(r, 'networks'))?.passing, at);
    assert.deepEqual(lasting(h), ['home']);
  }
});

test('house.network.passing: it counts for this connection alone, and not over a restart of the Mac', async (t) => {
  const h = await fakeHouse(t, { mark: null, confirmed: false });
  await goes(h, 'p1', true);
  assert.equal(h.view().network?.asks, 'first');
  says(h, 'p1', true);
  assert.equal(h.view().place, 'here');
  // The connection breaks. Should its mark ever come back it is a strange one.
  await goes(h, null);
  await goes(h, 'p1', true);
  assert.deepEqual(now(h), ['away', 'changed']);

  // The daemon alone starts anew: the connection still stands.
  says(h, 'p1', true);
  await h.house.end();
  const same = h.make();
  await same.begin();
  onEnd(t, same.end);
  assert.equal(same.keeper.place, 'here');
  await same.end();
  // The Mac started anew, and Xinu Host with it: another mark, whatever the network is.
  h.host.moves('p2', true);
  const next = h.make();
  await next.begin();
  onEnd(t, next.end);
  assert.equal(next.keeper.place, 'away');
  assert.equal(h.store.readTx((r) => hostState(r, 'networks'))?.passing, undefined);
});

test('house.network.passing: it stands with the state of this Mac, which no backup holds, and not with the homes', async (t) => {
  const h = await fakeHouse(t, { mark: null, confirmed: false });
  await goes(h, 'p1', true);
  says(h, 'p1', true);
  assert.deepEqual(lasting(h), []);
  assert.ok('host_state' in TABLES_OUT);
});

test('house.network.passing: once the home has a mark that lasts, the passing one goes', async (t) => {
  const h = await fakeHouse(t, { mark: null, confirmed: false });
  await goes(h, 'p1', true);
  says(h, 'p1', true);
  // The router has said who it is.
  await goes(h, 'router');
  assert.deepEqual(now(h), ['away', 'changed']);
  says(h, 'router');
  assert.deepEqual([...now(h), lasting(h)], ['here', undefined, ['router']]);
  assert.equal(h.store.readTx((r) => hostState(r, 'networks'))?.passing, undefined);
});

test('house.network: who does not open Rooms is asked in the chat after a day on another network, and once', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.hasThread();
  const asked = (): string[] => h.said().filter((l) => l.includes('new home?'));
  await goes(h, 'cafe');
  // An hour without a connection does not count.
  await h.clock.advance(ASKS_MS / 2);
  await goes(h, null);
  await h.clock.advance(3_600_000);
  await goes(h, 'cafe');
  assert.deepEqual(asked(), []);
  await h.clock.advance(ASKS_MS / 2 - 1);
  assert.deepEqual(asked(), []);
  await h.clock.advance(1);
  assert.match(
    asked().join('|'),
    /^The server has been on another network since [A-Z][a-z]+day\. Is this your new home\? Say so in Rooms, and until then I leave the things there alone\.$/,
  );
  await h.clock.advance(3 * ASKS_MS);
  assert.equal(asked().length, 1);
  // Nobody hears it of a place that is home, or of which they have said that it is not.
  await goes(h, 'home');
  await h.clock.advance(2 * ASKS_MS);
  await goes(h, 'hotel');
  no(h, 'hotel');
  await h.clock.advance(2 * ASKS_MS);
  assert.equal(asked().length, 1);
  assert.equal(h.view().network?.asks, 'no');
});

test('house.network: who has not begun with the house is not asked about it in the chat', async (t) => {
  const h = await fakeHouse(t, { confirmed: false });
  h.hasThread();
  await goes(h, 'cafe');
  await h.clock.advance(3 * ASKS_MS);
  assert.deepEqual([h.said(), h.view().network?.asks], [[], 'first']);
});

test('house.network: the current home alone can be forgotten, and its program stops', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  await goes(h, 'second');
  says(h, 'second');
  await h.house.keeper.settle();
  const forget = (mark: string): void => h.store.tx((tx) => h.house.isNoHome(tx, mark, true));
  assert.equal(h.view().homeMark, 'second');
  assert.throws(() => forget('home'), codeIs('conflict'));
  forget('second');
  await h.house.keeper.settle();
  assert.deepEqual([now(h), lasting(h)], [['away', 'no'], ['home']]);
  await assert.rejects(h.house.find(), codeIs('house_not_home'));
  await goes(h, 'home');
  assert.equal(h.view().homeMark, 'home');
});

test('house.network: discovery off points to Connections, unlike a connection that went away', async (t) => {
  const h = await fakeHouse(t, { mark: null, confirmed: false });
  assert.equal(h.view().discoveryOff, undefined);
  Object.assign(h.host, { discoveryOff: () => true });
  assert.equal(h.view().discoveryOff, true);
  assert.match(h.view().line, /discovery is off.*Connections/i);
});

test('house.network: a break while the daemon is down counts for neither the connection nor the reminder', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.hasThread();
  await goes(h, 'cafe');
  await h.clock.advance(ASKS_MS / 2);
  await h.house.end();
  h.host.moves(null);
  await h.clock.advance(ASKS_MS);
  const back = h.clock.now();
  h.host.moves('cafe');
  await h.clock.advance(3_600_000);
  const next = h.make();
  await next.begin();
  onEnd(t, next.end);
  assert.equal(h.store.readTx((r) => next.view(r)).network?.since, back);
  const asked = () => h.said().filter((line) => line.includes('new home?'));
  await h.clock.advance(ASKS_MS / 2 - 3_600_000 - 1);
  assert.deepEqual(asked(), []);
  await h.clock.advance(1);
  assert.equal(asked().length, 1);
});
