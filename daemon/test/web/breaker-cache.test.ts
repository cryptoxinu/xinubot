import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Breaker } from '../../src/web/breaker.ts';
import { NEWS_MS, WebCache } from '../../src/web/cache.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NAME = 'search:some';

function breaker(t: TestContext) {
  const s = tempStore(t);
  const refused: string[] = [];
  const make = (): Breaker =>
    new Breaker({ store: () => s.store, clock: s.clock, refused: (_t, p) => void refused.push(p) });
  return { s, refused, make, b: make() };
}
/** How long it rests now. */
const rest = (b: Breaker, now: number): number => {
  const a = b.allow(NAME);
  return a.ok ? 0 : a.until - now;
};

test('breaker.cooling: each kind of failure has its time, also after a restart', async (t) => {
  const { s, make, b } = breaker(t);
  b.report(NAME, 'payment');
  assert.equal(rest(b, s.clock.now()), 12 * HOUR);
  assert.equal(rest(make(), s.clock.now()), 12 * HOUR);

  const after = async (ms: number): Promise<number> => {
    await s.clock.advance(24 * HOUR);
    assert.equal(b.allow(NAME).ok, true);
    b.report(NAME, 'ok');
    b.report(NAME, 'rate_limit', { retryAfterMs: ms });
    return rest(b, s.clock.now());
  };
  assert.equal(await after(10 * MIN), 10 * MIN);
  assert.equal(await after(1), MIN);
  assert.equal(await after(90 * HOUR), 24 * HOUR);
});

test('breaker.cooling: a good answer to an older request ends no rest', (t) => {
  const { s, b } = breaker(t);
  assert.equal(b.allow(NAME).ok && b.allow(NAME).ok, true);
  b.report(NAME, 'rate_limit', { retryAfterMs: 10 * MIN });
  b.report(NAME, 'ok');
  assert.equal(rest(b, s.clock.now()), 10 * MIN);
  // Another key is let through, and its own good answer does end the rest.
  b.report(NAME, 'auth', { key: 'one' });
  assert.equal(b.allow(NAME, 'two').ok, true);
  b.report(NAME, 'ok');
  assert.equal(b.allow(NAME, 'one').ok, true);
});

test('breaker.cooling: without a time of theirs it rests 15 minutes, and twice as long each time up to 6 hours', async (t) => {
  const { s, b } = breaker(t);
  for (const minutes of [15, 30, 60, 120, 240, 360, 360]) {
    b.report(NAME, 'rate_limit');
    assert.equal(rest(b, s.clock.now()), minutes * MIN);
    await s.clock.advance(minutes * MIN);
    assert.deepEqual(b.allow(NAME), { ok: true });
  }
  b.report(NAME, 'ok');
  b.report(NAME, 'rate_limit');
  assert.equal(rest(b, s.clock.now()), 15 * MIN);
});

test('breaker.cooling: exactly one request finds out whether it is over', async (t) => {
  const { s, b } = breaker(t);
  b.report(NAME, 'payment');
  await s.clock.advance(12 * HOUR);
  assert.equal(b.look(NAME).ok, true);
  assert.equal(b.allow(NAME).ok, true);
  assert.equal(b.allow(NAME).ok, false);
  b.unused(NAME);
  assert.equal(b.allow(NAME).ok, true);
  b.report(NAME, 'timeout');
  assert.equal(rest(b, s.clock.now()), 5 * MIN);
  await s.clock.advance(5 * MIN);
  assert.equal(b.allow(NAME).ok, true);
  b.report(NAME, 'ok');
  assert.equal(b.allow(NAME).ok && b.allow(NAME).ok, true);
});

test('breaker.cooling: a refused key rests a day or until there is another, with one word to the owner', async (t) => {
  const { s, b, refused } = breaker(t);
  b.report(NAME, 'auth', { key: 'one' });
  assert.equal(b.allow(NAME, 'one').ok, false);
  assert.equal(b.allow(NAME, 'two').ok, true);
  b.report(NAME, 'auth', { key: 'two' });
  await s.clock.advance(24 * HOUR);
  assert.equal(b.allow(NAME, 'two').ok, true);
  b.report(NAME, 'auth', { key: 'two' });
  assert.deepEqual(refused, [NAME, NAME]);
});

test('breaker.cooling: three failures within five minutes, and not three in an hour', async (t) => {
  const { s, b } = breaker(t);
  for (const wait of [3 * MIN, 3 * MIN, 3 * MIN]) {
    b.report(NAME, 'server');
    assert.equal(b.allow(NAME).ok, true);
    await s.clock.advance(wait);
  }
  b.report(NAME, 'server');
  b.report(NAME, 'timeout');
  assert.equal(rest(b, s.clock.now()), 5 * MIN);
});

const key = { kind: 'search' as const, space: 'work', privateTo: '', query: 'tides' };
const cacheOf = (t: TestContext, mostBytes?: number) => {
  const s = tempStore(t);
  const parts = { store: () => s.store, blobs: () => s.blobs, clock: s.clock };
  return { s, cache: new WebCache({ ...parts, ...(mostBytes === undefined ? {} : { mostBytes }) }) };
};
const labels = { ...NO_LABELS, untrusted: true };

test('cache.repeat: kept for its time and its space alone, with its labels', async (t) => {
  const { s, cache } = cacheOf(t);
  cache.put(key, { value: { n: 1 }, labels, ttl: NEWS_MS });
  const got = await cache.get(key);
  assert.deepEqual(got, { value: { n: 1 }, labels, fetchedAt: s.clock.now() });
  assert.equal(await cache.get({ ...key, space: 'personal' }), null);
  assert.equal(await cache.get({ ...key, privateTo: 'dev_a' }), null);
  await s.clock.advance(5 * MIN);
  assert.equal(await cache.get(key, 5 * MIN - 1), null);
  assert.notEqual(await cache.get(key, 5 * MIN), null);
  await s.clock.advance(10 * MIN);
  assert.equal(await cache.get(key), null);
  cache.put(key, { value: 1, labels, ttl: 0 });
  assert.equal(await cache.get(key), null);
});

test('cache.repeat: an answer that may not be kept takes the older one away, with its file', async (t) => {
  const { s, cache } = cacheOf(t);
  const refs = () => s.store.readTx((r) => r.prepare('SELECT sum(refs) AS n FROM blobs').get()?.['n']);
  const newer = [
    () => cache.put(key, { value: 'new', labels, ttl: 0 }),
    () => cache.putBytes(key, Buffer.from('new'), { mediaType: 'image/png', labels, ttl: 0 }),
  ];
  for (const put of newer) {
    cache.put(key, { value: 'old', labels, ttl: HOUR });
    cache.put({ ...key, space: 'personal' }, { value: 'theirs', labels, ttl: HOUR });
    put();
    assert.equal(await cache.get(key), null);
    assert.equal((await cache.get({ ...key, space: 'personal' }))?.value, 'theirs');
    assert.equal(refs(), 1);
  }
});

test('cache.repeat: what is too old and the oldest of too much is dropped, with its file', async (t) => {
  const { s, cache } = cacheOf(t, 250);
  for (let i = 0; i < 4; i++) {
    cache.put({ ...key, query: String(i) }, { value: `${i}`.repeat(98), labels, ttl: HOUR });
    await s.clock.advance(1000);
  }
  cache.prune();
  const there = await Promise.all([0, 1, 2, 3].map((i) => cache.get({ ...key, query: String(i) })));
  assert.deepEqual(
    there.map((x) => x !== null),
    [false, false, true, true],
  );
  await s.clock.advance(HOUR);
  cache.prune();
  const left = (sql: string) => s.store.readTx((r) => r.prepare(sql).get()?.['n']);
  assert.equal(left('SELECT count(*) AS n FROM cache'), 0);
  assert.equal(left('SELECT sum(refs) AS n FROM blobs'), 0);
});

test('cache.repeat: one call for all who ask at once, which outlives the one who asked first', async (t) => {
  const { cache } = cacheOf(t);
  const { promise, resolve } = Promise.withResolvers<string>();
  let calls = 0;
  let stopped = false;
  const work = (signal: AbortSignal): Promise<string> => {
    calls += 1;
    signal.addEventListener('abort', () => (stopped = true));
    return promise;
  };
  const first = new AbortController();
  const a = cache.shared(key, first.signal, work);
  const b = cache.shared(key, new AbortController().signal, work);
  first.abort(new Error('the owner stopped it'));
  await assert.rejects(a, /stopped it/);
  assert.equal(stopped, false);
  resolve('found');
  assert.equal(await b, 'found');
  assert.equal(calls, 1);
  await cache.shared(key, new AbortController().signal, work);
  assert.equal(calls, 2);
});
