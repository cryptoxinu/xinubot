import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { PageCards } from '../../src/web/link-cards.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG, open } from '../support/pages.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { SPACE, webLab } from '../support/web-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const SHOP = 'https://example.org/shop';

test('link.audience: a page is of the talk that asked for it, also when it was there already', async (t) => {
  const x = await webLab(t);
  x.web.set('example.org/shop', { body: page('Shop', LONG) });
  const cards = x.p.port('linkCards') as PageCards;
  const opens = async (privateTo: string | null): Promise<void> => {
    const thread = x.p.thread();
    x.p.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([privateTo, thread]));
    x.p.say(thread, `Please look at ${SHOP}`);
    const w = await x.p.atWork({ thread });
    const got = await open(x, w, SHOP);
    assert.equal(got.pages[0]?.['status'], 'ok');
    await w.end();
    await cards.done();
  };
  const seenBy = async (...devices: string[]): Promise<(string | undefined)[]> =>
    Promise.all(devices.map(async (d) => (await cards.of(SPACE, SHOP, d))?.title));
  await opens('dev_a');
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', undefined, undefined]);
  await opens('dev_b');
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', 'Shop', undefined]);
  await opens(null);
  assert.deepEqual(await seenBy('dev_a', 'dev_b', 'dev_c'), ['Shop', 'Shop', 'Shop']);
  assert.equal(x.web.hits('example.org/shop'), 1, 'each of them got the copy of the first');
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
  assert.equal(web.hits('example.org/shop'), 1);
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
