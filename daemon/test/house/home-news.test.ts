import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { test } from 'node:test';
import { NOWHERE, isBehindHome, isOfHome, isPrivateNetwork } from '../../src/house/local/address.ts';
import { HOLDS_MS, HomeNews, type SaidHome, firstPlace, sayHome } from '../../src/house/local/home-news.ts';
import { secretsOver } from '../../src/house/local/secrets.ts';
import { until } from '../support/scripted-client.ts';

const HOME: Omit<SaidHome, 'until'> = {
  ...{ interface: 'en0', v4: '192.168.4.9', v6: 'fe80::9%en0' },
  prefixes: ['192.168.4.0/22', 'fd12:3456:789a:1::/64'],
  routes: [{ prefix: 'fd42:1:2:3::/64', router: 'fe80::1%en0' }],
  own: ['192.168.4.9', 'fe80::9%en0', '2001:db8::9'],
};
/** Two clocks that a test sets apart from each other. */
const times = () => {
  const t = { wall: 1_800_000_000_000, ran: 5_000 };
  return { t, clock: { now: () => t.wall, elapsed: () => t.ran } };
};

test('house.home: what Xinu Host says is the home for 45 seconds, and by neither clock for longer', () => {
  const { t, clock } = times();
  const news = new HomeNews(clock);
  assert.deepEqual(news.home(), NOWHERE, 'nobody has said it yet');
  const hear = (left = HOLDS_MS): void => news.hear({ home: { ...HOME, until: t.wall + left } });
  hear();
  assert.deepEqual(news.place, { interface: 'en0', v4: '192.168.4.9', v6: 'fe80::9%en0' });
  assert.equal(isOfHome('192.168.5.5', news.home()), true);
  assert.equal(isBehindHome('fd42:1:2:3::5', news.home(), t.ran), true);
  // The time of day stands still or is set back, and time passes all the same.
  t.ran += HOLDS_MS;
  t.wall -= 3_600_000;
  assert.deepEqual([news.home(), news.place], [NOWHERE, null]);
  // The computer slept, and its own clock with it.
  hear();
  t.wall += HOLDS_MS;
  assert.deepEqual([news.home(), news.place], [NOWHERE, null]);
  // Each word holds for as long as it says.
  hear(1_000);
  t.ran += 999;
  assert.notEqual(news.place, null);
  t.ran += 1;
  assert.equal(news.place, null);
});

test('house.home: a word that is too old, for a later day, or about a key says nothing', () => {
  const { t, clock } = times();
  for (const until of [
    t.wall,
    t.wall - 1,
    t.wall + HOLDS_MS + 1_001,
    Number.NaN,
    Infinity,
    null,
    String(t.wall + 9),
  ]) {
    const news = new HomeNews(clock);
    news.hear({ home: { ...HOME, until: t.wall + HOLDS_MS } });
    news.hear({ home: { ...HOME, until } });
    assert.deepEqual(news.home(), NOWHERE, String(until));
  }
  const news = new HomeNews(clock);
  news.hear({ home: { ...HOME, until: t.wall + HOLDS_MS } });
  news.hear({ id: 1, value: null });
  news.hear({ waysOut: null });
  assert.notEqual(news.place, null);
  news.hear({ home: null });
  assert.equal(news.place, null, 'not known');
});

test('house.home: one part that no home has makes all of it unknown', () => {
  const { t, clock } = times();
  const bad: [string, object][] = [
    ['a global network beside a private one', { prefixes: [...HOME.prefixes, '2001:db8:0:1::/64'] }],
    ['a network of the internet', { prefixes: ['198.51.100.0/24'] }],
    ['all addresses', { prefixes: ['0.0.0.0/0'] }],
    ['wider than what is private', { prefixes: ['192.0.0.0/8'] }],
    ['all that is private', { prefixes: ['fc00::/7'] }],
    ['a provider that shares its addresses', { prefixes: ['100.64.0.0/10'] }],
    ['this computer', { prefixes: ['127.0.0.0/8'] }],
    ['link-local as a network', { prefixes: ['fe80::/64'] }],
    ['no size', { prefixes: ['192.168.4.0'] }],
    ['a list that is none', { prefixes: '192.168.4.0/22' }],
    ['too many', { prefixes: Array.from({ length: 17 }, (_, i) => `192.168.${i}.0/24`) }],
    ['a tunnel', { interface: 'utun4', v6: null, routes: [] }],
    ['this computer alone', { interface: 'lo0', v6: null, routes: [] }],
    ['no name of an interface', { interface: 'en0 ', v6: null, routes: [] }],
    ['an address of the internet', { v4: '198.51.100.9' }],
    ['a link-local address on another interface', { v6: 'fe80::9%en1' }],
    ['a link-local address of nobody knows where', { v6: 'fe80::9' }],
    ['a global one in its place', { v6: '2001:db8::9' }],
    ['no address at all', { v4: null, v6: null }],
    ['a route to a global network', { routes: [{ prefix: '2001:db8:0:1::/64', router: 'fe80::1%en0' }] }],
    ['a route to everything', { routes: [{ prefix: '::/0', router: 'fe80::1%en0' }] }],
    ['a wide route', { routes: [{ prefix: 'fd42:1:2::/48', router: 'fe80::1%en0' }] }],
    ['a route of the older kind', { routes: [{ prefix: '192.168.9.0/24', router: 'fe80::1%en0' }] }],
    ['a router on another interface', { routes: [{ prefix: 'fd42:1:2:3::/64', router: 'fe80::1%utun4' }] }],
    ['a router that is no neighbour', { routes: [{ prefix: 'fd42:1:2:3::/64', router: 'fd12::1' }] }],
    ['a route that is none', { routes: [null] }],
    ['no word of the addresses of this Mac', { own: undefined }],
    ['an address of this Mac that is none', { own: ['192.168.4.9', 'here'] }],
  ];
  for (const [why, part] of bad) {
    const news = new HomeNews(clock);
    const until = t.wall + HOLDS_MS;
    news.hear({ home: { ...HOME, until } });
    assert.notEqual(news.place, null);
    news.hear({ home: { ...HOME, ...part, until } });
    assert.deepEqual([news.home(), news.place], [NOWHERE, null], why);
  }
  for (const no of [7, 'home', [], {}]) {
    const news = new HomeNews(clock);
    news.hear({ home: no });
    assert.equal(news.place, null);
  }
  assert.equal(isPrivateNetwork('172.16.0.0/12'), true);
  assert.equal(isPrivateNetwork('172.0.0.0/11'), false);
});

test('house.home: it comes over the channel of the keys, the first one is waited for, and its end leaves no home', async () => {
  const { t, clock } = times();
  const news = new HomeNews(clock);
  const [mine, theirs] = duplexPair();
  secretsOver(mine, news);
  const first = firstPlace(news);
  let came = false;
  void first.then(() => (came = true));
  sayHome(theirs, null);
  sayHome(theirs, { ...HOME, prefixes: ['0.0.0.0/0'], until: t.wall + HOLDS_MS });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(came, false, 'neither "not known" nor a bad one is a home');
  sayHome(theirs, { ...HOME, until: t.wall + HOLDS_MS });
  assert.equal((await first).interface, 'en0');
  const places: (string | null)[] = [];
  const off = news.onPlace((p) => void places.push(p.v4));
  sayHome(theirs, { ...HOME, v4: '192.168.4.10', until: t.wall + HOLDS_MS });
  await until(() => places.length === 1, 'the address of this Mac is another one');
  assert.deepEqual(places, ['192.168.4.10']);
  off();
  theirs.destroy();
  mine.destroy();
  await until(() => news.place === null, 'Xinu Host has gone');
});
