import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { setAutomationGate } from '../../src/engine/registry.ts';
import { NONE } from '../../src/tools/labels.ts';
import { type CacheKey, DAY_MS, WebCache } from '../../src/web/cache.ts';
import type { PageCards } from '../../src/web/link-cards.ts';
import type { AtWork } from '../support/engine-start.ts';
import { hit } from '../support/fake-search.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG, errorOf, open } from '../support/pages.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { SPACE, type WebLab, webLab } from '../support/web-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://example.org/shop';

test('link.audience: a page and its card are of the talk that asked for it, and no other one learns of them', async (t) => {
  const x = await webLab(t);
  x.web.set('example.org/shop', { body: page('Shop', LONG) });
  const cards = x.p.port('linkCards') as PageCards;
  const opens = async (privateTo: string | null): Promise<JsonObject | undefined> => {
    const thread = x.p.thread();
    x.p.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([privateTo, thread]));
    x.p.say(thread, `Please look at ${SHOP}`);
    const w = await x.p.atWork({ thread });
    const got = await open(x, w, SHOP);
    assert.equal(got.pages[0]?.['status'], 'ok');
    await w.end();
    await cards.done();
    return got.pages[0];
  };
  const hits = (): number => x.web.hits('example.org/shop');
  const seenBy = async (...devices: string[]): Promise<(string | undefined)[]> =>
    Promise.all(devices.map(async (d) => (await cards.of(SPACE, SHOP, d))?.title));
  assert.equal((await opens('dev_a'))?.['cached'], undefined);
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', undefined, undefined]);
  assert.equal((await opens('dev_b'))?.['cached'], undefined);
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', 'Shop', undefined]);
  x.web.set('example.org/shop', { body: page('Shop', `Open today. ${LONG}`) });
  const shared = await opens(null);
  assert.equal(shared?.['cached'], undefined, 'nobody is told that another one has read it');
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', 'Shop', 'Shop']);
  assert.equal(hits(), 3, 'each audience asked the site for itself');
  for (const again of ['dev_a', 'dev_b', null]) assert.equal((await opens(again))?.['cached'], true);
  assert.equal(hits(), 3, 'and has its own copy after that');
});

const looks: Turn = calls({ name: 'web_fetch', args: { op: 'fetch', urls: [SHOP] } });

async function lab(t: TestContext, turns: Turn[]) {
  const web = await startFixtureWeb(t);
  web.set('example.org/shop', { body: page('Shop', LONG) });
  const d = await wholeDaemon(t, turns, { web });
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const done = (): Promise<void> => (d.host.port('linkCards') as PageCards).done();
  return { d, web, other, done };
}
const privateThread = async (d: WholeDaemon): Promise<string> => {
  const id = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, id]));
  return id;
};
/** The last thing that the bot said there. */
const saidIn = (d: WholeDaemon, thread: string): string =>
  String(
    d.rows(
      "SELECT id FROM messages WHERE role = 'bot' AND thread_id = ? ORDER BY n DESC LIMIT 1",
      thread,
    )[0]?.['id'],
  );
const cardsOf = async (device: ScriptedDevice, message: string): Promise<unknown[]> =>
  ((await device.call('GET', `/messages/${message}/links`))['cards'] as JsonObject[]).map((c) => c['url']);

test('daemon.link_audience: a page of a private talk has a card on its device alone, until a shared talk opens it', async (t) => {
  const { d, web, other, done } = await lab(t, [
    ...[looks, says('It is a shop.')],
    says(`The shop is at ${SHOP}`),
    ...[looks, says('It is open.')],
  ]);
  assert.equal(
    await d.ask(await privateThread(d), `Look at ${SHOP}`),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  await done();
  const shared = await d.thread();
  assert.equal(await d.ask(shared, `Where is it, ${SHOP} or elsewhere?`), 'succeeded');
  const message = saidIn(d, shared);
  assert.deepEqual(await cardsOf(d.phone, message), [SHOP]);
  assert.deepEqual(await cardsOf(other, message), []);
  assert.equal(await d.ask(shared, `Is ${SHOP} open?`), 'succeeded', d.lines.slice(-8).join(''));
  await done();
  assert.deepEqual(await cardsOf(other, message), [SHOP]);
  assert.equal(web.hits('example.org/shop'), 2, 'the shared talk asked for itself');
  d.script.check();
});

test('daemon.link_audience: what a watch reads is of the talk that asked for the watch, and no step of a tool says so', async (t) => {
  const watch: JsonObject = {
    ...{ name: 'The shop', slug: 'watch' },
    script: { language: 'sh', source: 'echo \'{"result":"nothing"}\'' },
    trigger: {
      ...{ kind: 'event_source', source: { type: 'web', url: SHOP, everyMinutes: 60 } },
      ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
    },
  };
  const create = calls({
    name: 'tool_call',
    args: { op: 'call', name: 'schedule', operation: 'create', args: { automation: watch } },
  });
  const { d, other, done } = await lab(t, [
    ...[create, says('I look at it each hour.')],
    says(`The shop is at ${SHOP}`),
  ]);
  assert.equal(await d.host.need('triggers'), 'ready', d.lines.slice(-8).join(''));
  assert.equal(await d.ask(await privateThread(d), `Watch ${SHOP} for me.`), 'succeeded');
  const watched = "SELECT state FROM watches WHERE source = 'event:web'";
  await until('it has looked', () => typeof d.rows(watched)[0]?.['state'] === 'string');
  await done();
  // The talk that asked for it was days ago, and the watch goes on.
  d.store.tx((tx) => tx.prepare('UPDATE steps SET started_at = 1, ended_at = 1').run());
  const shared = await d.thread();
  assert.equal(await d.ask(shared, `Where is it, ${SHOP} or elsewhere?`), 'succeeded');
  const message = saidIn(d, shared);
  assert.deepEqual(await cardsOf(d.phone, message), [SHOP]);
  assert.deepEqual(await cardsOf(other, message), []);
  d.script.check();
});

/** It keeps no automations, and still lets the work of one go on: without that it would have no tools. */
const labOfAutomations = (t: TestContext): Promise<WebLab> =>
  webLab(t, {
    wire: () => {
      setAutomationGate(() => null);
    },
  });
/** No device and not all: the talk is not there any more, so nobody can say whose it was. */
const GONE = 'gone';
const reader = async (x: WebLab, whose: string | null): Promise<AtWork> => {
  const thread = x.p.thread();
  x.p.tx((tx) =>
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([whose === GONE ? null : whose, thread]),
  );
  x.p.say(thread, `Please look at ${SHOP}`);
  const w = await x.p.atWork({ thread });
  if (whose === GONE)
    x.p.tx((tx) => {
      // The run is of an automation whose talk is not there any more.
      tx.prepare("INSERT INTO meta (key, value, created_at) VALUES (?, '[0]', 0)").run([
        `automation_run_audience:${w.run.id}`,
      ]);
      tx.prepare("UPDATE runs SET automation = 'watch' WHERE id = ?").run([w.run.id]);
    });
  return w;
};

test('page.audience: whoever reads for nobody gets no copy, leaves none, and shares no request', async (t) => {
  const x = await labOfAutomations(t);
  x.web.set('example.org/shop', { body: page('Shop', LONG) });
  for (const [n, whose] of ['dev_a', GONE, GONE].entries()) {
    const w = await reader(x, whose);
    const { pages } = await open(x, w, SHOP);
    assert.deepEqual([pages[0]?.['status'], pages[0]?.['cached']], ['ok', undefined]);
    assert.equal(x.web.hits('example.org/shop'), n + 1);
    await w.end();
  }
});

test('page.audience: a copy from before that says of nobody is given to nobody', async (t) => {
  const x = await labOfAutomations(t);
  x.web.set('example.org/shop', { body: page('Shop', LONG) });
  const first = await reader(x, null);
  await open(x, first, SHOP);
  await first.end();
  // As it was kept until now: under a key without an audience, and later without a word on it.
  const store = () => x.p.f.store ?? assert.fail('it has not begun');
  const old = new WebCache({ store, blobs: () => x.p.port('blobs'), clock: x.p.clock });
  const kept = { finalUrl: SHOP, title: 'Old', text: 'An old copy.', via: 'local' };
  old.forget({ kind: 'fetch', space: SPACE, privateTo: '', url: SHOP });
  const about = { value: { page: kept }, labels: NONE, ttl: DAY_MS };
  const unsaid = { kind: 'fetch' as const, space: SPACE, privateTo: null, url: SHOP };
  old.put(unsaid, about);
  const before = WebCache.key({ kind: 'fetch', space: SPACE, url: SHOP } as unknown as CacheKey);
  x.p.tx((tx) => tx.prepare('UPDATE cache SET key = ? WHERE key = ?').run([before, WebCache.key(unsaid)]));
  old.put(unsaid, about);
  for (const whose of [null, 'dev_a', GONE]) {
    const w = await reader(x, whose);
    const { pages } = await open(x, w, SHOP);
    assert.deepEqual([pages[0]?.['title'], pages[0]?.['cached']], ['Shop', undefined]);
    await w.end();
  }
});

test('page.audience: two that read at the same moment for different audiences ask the site twice', async (t) => {
  const x = await labOfAutomations(t);
  x.web.set('example.org/shop', { body: page('Shop', LONG) });
  const [a, b, c] = [await reader(x, 'dev_a'), await reader(x, null), await reader(x, null)];
  const got = await Promise.all([a, b, c].map((w) => open(x, w, SHOP)));
  assert.deepEqual(
    got.map(({ pages }) => pages[0]?.['cached']),
    [undefined, undefined, undefined],
  );
  assert.equal(x.web.hits('example.org/shop'), 2, 'the two of the space share one');
});

test('page.audience: a page that is gone is known to its reader alone, and a site that wants rest gets it from all', async (t) => {
  const x = await labOfAutomations(t);
  x.web.set('example.org/shop', { status: 404, body: 'no' });
  for (const whose of ['dev_a', 'dev_a', null]) {
    const w = await reader(x, whose);
    assert.match(errorOf((await open(x, w, SHOP)).pages[0]), /no such page/);
    await w.end();
  }
  assert.equal(x.web.hits('example.org/shop'), 2);
  x.web.set('example.org/busy', { status: 429, body: 'slow down' });
  for (const whose of ['dev_a', null, GONE]) {
    const w = await reader(x, whose);
    const { pages } = await open(x, w, 'https://example.org/busy');
    assert.equal(pages[0]?.['status'], 'not_read');
    await w.end();
  }
  assert.equal(x.web.hits('example.org/busy'), 1, 'the limit of a site counts for all of us together');
});

test('search.audience: what one talk searched for is kept for its own audience alone', async (t) => {
  const x = await webLab(t);
  x.list('tavily');
  x.search.answers('tavily', [hit(1)]);
  const search = async (whose: string | null): Promise<unknown> => {
    const w = await reader(x, whose);
    const { cached, results } = await x.ask(w, 'best tent for snow');
    assert.equal((results as unknown[]).length, 1);
    await w.end();
    return cached;
  };
  assert.deepEqual([await search('dev_a'), await search(null)], [undefined, undefined]);
  assert.deepEqual([await search('dev_a'), await search(null)], [true, true]);
  assert.equal(x.search.hits('tavily'), 2);
});
