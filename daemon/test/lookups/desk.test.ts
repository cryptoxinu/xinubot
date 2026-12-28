import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Audience } from '../../src/engine/automation-visibility.ts';
import { XinuError } from '../../src/errors.ts';
import { LookupDesk } from '../../src/lookups/desk.ts';
import { PlaceFinder } from '../../src/lookups/places/finder.ts';
import { KEPT_MS, forecastPort } from '../../src/lookups/weather/forecast.ts';
import { Breaker } from '../../src/web/breaker.ts';
import { WebCache } from '../../src/web/cache.ts';
import { settle } from '../support/fake-clock.ts';
import { forecastAnswer, place } from '../support/lookup-answers.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
type Asked = { row: string; values: Record<string, unknown>; at: number };

/** The desk on a real cache and breaker. `answer` plays the services. */
function lab(t: TestContext, answer: (a: Asked) => unknown) {
  const { store, blobs, clock } = tempStore(t);
  const asked: Asked[] = [];
  const the = { isOn: true };
  const cache = new WebCache({ store: () => store, blobs: () => blobs, clock });
  const breaker = new Breaker({ store: () => store, clock, refused: () => assert.fail('it has no key') });
  const desk = new LookupDesk({
    ...{ clock, cache: () => cache, breaker: () => breaker, isOn: () => the.isOn, gaps: { places: 1100 } },
    sources: () => ({
      async ask(row, values) {
        const one = { row, values, at: clock.elapsed() };
        asked.push(one);
        await settle();
        return JSON.stringify(answer(one));
      },
    }),
  });
  return { desk, clock, asked, the };
}
const HERE = { lat: 38.71667, lon: -9.13333 };
const o = (space = 'personal', audience: Audience = 'space') => ({
  ...{ space, audience },
  signal: new AbortController().signal,
});
const fails = (status: number, retryAfterMs?: number) => () => {
  throw new XinuError('tool_failed', 'no', {
    status,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
};

test('forecast.port: a rounded place, one request for all that ask at once, and nobody is asked again for half an hour', async (t) => {
  const x = lab(t, () => forecastAnswer({ zone: 'Europe/Lisbon', now: x.clock.now() }));
  const port = forecastPort(x.desk, () => x.the.isOn);
  const near = { lat: 38.6801, lon: -9.1101 };
  const both = await Promise.all([port.at(HERE, o()), port.at(near, o())]);
  assert.deepEqual(
    x.asked.map((a) => a.values),
    [{ latitude: 38.7, longitude: -9.1 }],
  );
  assert.equal(both[0].zone, 'Europe/Lisbon');
  await x.clock.advance(29 * MINUTE);
  const again = await port.at(HERE, o());
  assert.deepEqual([x.asked.length, x.clock.now() - again.readAt], [1, 29 * MINUTE], 'it says how old it is');
  await port.at(HERE, o('work'));
  assert.equal(x.asked.length, 2, 'what one space has read, no other one is given');
  await x.clock.advance(2 * MINUTE);
  await port.at(HERE, o());
  assert.equal(x.asked.length, 3);
  await port.at(HERE, { ...o(), maxAgeMs: 0 });
  assert.equal(x.asked.length, 3 + Number(x.clock.passes > 0));
});

test('forecast.port: a silent service leaves the last answer for six hours and is then said to be silent', async (t) => {
  let answer: () => unknown = () => forecastAnswer({ zone: 'Europe/Lisbon', now: x.clock.now() });
  const x = lab(t, () => answer());
  const port = forecastPort(x.desk, () => x.the.isOn);
  const { readAt } = await port.at(HERE, o());
  answer = fails(500);
  await x.clock.advance(3 * HOUR);
  assert.equal((await port.at(HERE, o())).readAt, readAt);
  // A page of a hotel network in its place is no answer either.
  answer = () => ({ error: true });
  assert.equal((await port.at(HERE, o())).readAt, readAt);
  await x.clock.advance(KEPT_MS);
  await assert.rejects(port.at(HERE, o()), codeIs('tool_failed'));
});

test('desk.rest: a service that is over its limit is left alone, and one that turns us away for a day', async (t) => {
  for (const [answer, rest] of [
    [fails(429, 20 * MINUTE), 20 * MINUTE],
    [fails(403), 24 * HOUR],
  ] as const) {
    const x = lab(t, answer);
    const port = forecastPort(x.desk, () => x.the.isOn);
    const ask = () => assert.rejects(port.at(HERE, o()), codeIs('tool_failed'));
    await ask();
    await x.clock.advance(rest - MINUTE);
    await ask();
    assert.equal(x.asked.length, 1);
    await x.clock.advance(2 * MINUTE);
    await ask();
    assert.equal(x.asked.length, 2);
  }
});

test('desk.audience: each audience asks for itself, and one that nobody knows leaves no copy', async (t) => {
  const x = lab(t, () => [place('Late Pharmacy')]);
  const finder = new PlaceFinder(x.desk);
  const askedBy = async (...audiences: Audience[]): Promise<number> => {
    const before = x.asked.length;
    const all = Promise.all(audiences.map((a) => finder.find({ name: 'pharmacy' }, o('personal', a))));
    for (let n = 0; n < audiences.length; n++) await x.clock.advance(1100);
    await all;
    return x.asked.length - before;
  };
  const [one, two] = [{ device: 'dev_a' }, { device: 'dev_b' }];
  assert.equal(await askedBy(one, one), 1, 'who hears the same shares the question');
  assert.equal(await askedBy(two, 'space'), 2);
  assert.equal(await askedBy(one, two, 'space'), 0, 'and each has its own copy after that');
  assert.equal(await askedBy('nobody', 'nobody'), 2);
});

test('desk.switch: without the yes nothing leaves, also when it is taken back while a question waits', async (t) => {
  const x = lab(t, () => [place('Late Pharmacy')]);
  const finder = new PlaceFinder(x.desk);
  const find = (name: string) => finder.find({ name }, o());
  await find('one');
  const waits = assert.rejects(find('two'), codeIs('policy_blocked'));
  await settle();
  x.the.isOn = false;
  await x.clock.advance(2000);
  await waits;
  // What was read before is not given either: the owner has switched it off.
  await assert.rejects(find('one'), codeIs('policy_blocked'));
  assert.equal(x.asked.length, 1);
});

test('desk.pace: the map is asked at most once a second, in the order of the questions', async (t) => {
  const x = lab(t, () => [place('Late Pharmacy')]);
  const finder = new PlaceFinder(x.desk);
  const all = Promise.all(['a1', 'b2', 'c3'].map((name) => finder.find({ name }, o())));
  await x.clock.advance(5000);
  await all;
  assert.deepEqual(
    x.asked.map((a) => a.values['q']),
    ['a1', 'b2', 'c3'],
  );
  const [a, b, c] = x.asked.map((one) => one.at);
  assert.ok((b ?? 0) - (a ?? 0) >= 1000 && (c ?? 0) - (b ?? 0) >= 1000);
  // Whoever leaves while waiting asks nobody.
  const stop = new AbortController();
  void finder.find({ name: 'd4' }, o()).catch(() => undefined);
  const left = assert.rejects(finder.find({ name: 'e5' }, { ...o(), signal: stop.signal }));
  await settle();
  stop.abort(new Error('stopped'));
  await left;
  await x.clock.advance(5000);
  assert.ok(!x.asked.some((one) => one.values['q'] === 'e5'));
});

test('places.near: around the place that was named, nearest first, and wider when there is too little', async (t) => {
  const found = [place('Far', { lat: 51.56, id: 2 }), place('Close', { lat: 51.5395, id: 1 })];
  const x = lab(t, ({ values }) => {
    if (values['q'] === 'Camden Town') return [place('Camden Town', { lat: 51.53912, lon: -0.14263 })];
    if (values['q'] === 'Nowhere at all') return [];
    return x.asked.length < 3 ? found.slice(1) : found;
  });
  const finder = new PlaceFinder(x.desk);
  const ask = async (text: string) => {
    const answer = finder.find({ kind: 'cafe', near: { text } }, o());
    for (let i = 0; i < 4; i++) await x.clock.advance(1100);
    return answer;
  };
  const looked = await ask('Camden Town');
  assert.deepEqual(
    [looked.around, looked.found.map((f) => f.name)],
    ['Camden Town, London', ['Close', 'Far']],
  );
  assert.ok((looked.found[0]?.km ?? 9) < 0.2);
  assert.deepEqual(
    x.asked.map(({ values }) => [values['q'], values['viewbox'] ?? null]),
    [
      ['Camden Town', null],
      ['[amenity=cafe]', '-0.16,51.55,-0.12,51.53'],
      ['[amenity=cafe]', '-0.23,51.59,-0.05,51.49'],
    ],
  );
  assert.deepEqual([(await ask('Nowhere at all')).unknownArea, x.asked.length], [true, 4]);
});
