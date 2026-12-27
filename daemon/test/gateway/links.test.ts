import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock, MessageLinksAnswer } from '@xinu/proto';
import { forgetUploads, forgetUploadsOf } from '../../src/gateway/files.ts';
import { idMaker } from '../../src/ids.ts';
import { DAY_MS, WebCache } from '../../src/web/cache.ts';
import type { PageFetcher } from '../../src/web/fetch/pipeline.ts';
import { PageCards } from '../../src/web/link-cards.ts';
import { fakeModule } from '../support/fake-start.ts';
import { finished } from '../support/finished-run.ts';
import { paired } from '../support/paired.ts';
import { pngOf } from '../support/picture.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';

const TENTS = 'https://example.org/tents';

/** `privateTo`: the device whose private talk read it; null where nobody can say whose it was. */
interface ReadOf {
  space?: string;
  finalUrl?: string;
  withPictures?: boolean;
  isKept?: boolean;
  privateTo?: string | null;
}

/** The gateway with the real cards over the real cache. `asked`: every address that anything went out for. */
async function lab(t: TestContext) {
  const asked: string[] = [];
  const pictures = new Map([
    ['https://example.org/icon.png', pngOf(16, 16)],
    ['https://example.org/big.png', pngOf(64, 32)],
  ]);
  const pages = {
    follow(url: URL) {
      asked.push(url.href);
      return Promise.resolve({ got: { status: 200, body: pictures.get(url.href) ?? Buffer.alloc(0) } });
    },
  } as unknown as PageFetcher;
  let made: PageCards | undefined;
  const web = fakeModule('web', {
    wire(h) {
      const cache = new WebCache({ store: () => h.store, blobs: () => h.port('blobs'), clock: h.clock });
      made = new PageCards({ cache, pages, shrink: (bytes) => Promise.resolve(bytes) });
      h.provide('linkCards', made);
    },
  });
  const p = await paired(t, { modules: [web] });
  const { g } = p;
  const newId = idMaker(g.clock);
  return {
    ...{ ...p, asked, newId },
    /** What stands in the store when a bot has read this page. */
    async read(url: string, o: ReadOf = {}) {
      const { space = 'work', finalUrl = url, withPictures = false, isKept = false, privateTo } = o;
      const audience =
        privateTo === undefined ? 'space' : privateTo === null ? 'nobody' : { device: privateTo };
      const parts = { icon: 'https://example.org/icon.png', picture: 'https://example.org/big.png' };
      made?.read(
        { space, url, audience, isKept },
        {
          ...{ finalUrl, title: `Title of ${finalUrl}`, text: '', via: 'local' },
          card: { site: 'The tent shop', ...(withPictures ? parts : {}) },
        },
      );
      await made?.done();
    },
    say(threadId: string, text: string, role: 'bot' | 'peer' = 'bot', more: MessageBlock[] = []) {
      const id = newId('msg');
      const blocks: MessageBlock[] = [{ type: 'text', text }, ...more];
      const from = { source: 'bot', origin: 'agent' } as const;
      g.host.store.tx((x) => x.putMessage({ id, threadId, role, ...from, blocks }));
      return id;
    },
    /** The owner's own words come in by another way than those of a bot. */
    ownerSays: (threadId: string, text: string): string =>
      g.host.store.tx((x) =>
        x.acceptOwnerMessage({
          ...{ threadId, deviceId: p.phone.id, clientOpId: 'own-words', blocks: typed(text) },
        }),
      ).messageId,
  };
}
const linksOf = async (d: ScriptedDevice, id: string): Promise<MessageLinksAnswer['cards']> =>
  ((await d.call('GET', `/messages/${id}/links`)) as unknown as MessageLinksAnswer).cards;
const urlsOf = async (d: ScriptedDevice, id: string): Promise<string[]> =>
  (await linksOf(d, id)).map((c) => c.url);

test('links.card: a page that was read has its card, and its pictures are for the device that was given it', async (t) => {
  const x = await lab(t);
  const mac = await x.add('mac');
  await x.read(TENTS, { withPictures: true });
  const before = x.asked.length;
  const id = x.say(x.g.thread(), `Light ones are [here](${TENTS}).`);
  const [card, ...more] = await linksOf(x.phone, id);
  assert.deepEqual(more, []);
  assert.deepEqual([card?.url, card?.title, card?.site], [TENTS, `Title of ${TENTS}`, 'The tent shop']);
  const status = async (d: ScriptedDevice, sha = ''): Promise<unknown[]> => {
    const a = await d.raw('GET', `/blobs/${sha}`);
    return a.status === 200 ? [200, a.headers['content-type']] : [a.status];
  };
  assert.deepEqual(await status(x.phone, card?.picture), [200, 'image/png']);
  assert.deepEqual(await status(x.phone, card?.icon), [200, 'image/png']);
  assert.deepEqual(await status(mac, card?.picture), [404], 'it was told of no card');
  assert.deepEqual(await linksOf(mac, id), [card]);
  assert.deepEqual(await status(mac, card?.picture), [200, 'image/png']);
  assert.equal(x.asked.length, before, 'nothing goes out for a card');
});

test('links.card: a page that nobody read, or that was read in another space, stays a link', async (t) => {
  const x = await lab(t);
  const id = x.say(x.g.thread({ space: 'work' }), `See ${TENTS} and https://example.org/never.`);
  assert.deepEqual(await linksOf(x.phone, id), []);
  await x.read(TENTS, { space: 'personal' });
  assert.deepEqual(await linksOf(x.phone, id), []);
  const there = x.say(x.g.thread({ space: 'personal' }), `See ${TENTS}.`);
  assert.deepEqual(await urlsOf(x.phone, there), [TENTS]);
  assert.deepEqual(x.asked, []);
});

test('links.card: only what a bot says has cards, and not what it wrote down for itself', async (t) => {
  const x = await lab(t);
  await x.read(TENTS);
  const thread = x.g.thread();
  assert.deepEqual(await linksOf(x.phone, x.ownerSays(thread, TENTS)), []);
  assert.deepEqual(await urlsOf(x.phone, x.say(thread, TENTS, 'peer')), [TENTS]);
  const note: MessageBlock = { type: 'text', text: TENTS, checkpoint: true };
  assert.deepEqual(await linksOf(x.phone, x.say(thread, 'Half done.', 'bot', [note])), []);
});

test('links.card: two addresses of one page are one card, in the order of the words, and there are six at most', async (t) => {
  const x = await lab(t);
  const urls = Array.from({ length: 8 }, (_, n) => `https://example.org/page-${n}`);
  for (const url of urls) await x.read(url);
  await x.read('https://example.org/short', { finalUrl: urls[1] ?? '' });
  const thread = x.g.thread();
  const twice = x.say(thread, `https://example.org/short then ${urls[0]}#part, ${urls[0]} and ${urls[1]}`);
  assert.deepEqual(await urlsOf(x.phone, twice), [urls[1], urls[0]]);
  assert.deepEqual(await urlsOf(x.phone, x.say(thread, urls.join('\n'))), urls.slice(0, 6));
});

test('links.private: a message in a private talk of another device looks like one that is not there', async (t) => {
  const x = await lab(t);
  const mac = await x.add('mac');
  await x.read(TENTS);
  const id = x.say(x.g.thread({ privateTo: x.phone.id }), TENTS);
  const refusal = async (of: string): Promise<string> => {
    const a = await mac.raw('GET', `/messages/${of}/links`);
    return `${a.status} ${a.bytes.toString()}`.replaceAll(of, 'id');
  };
  const hidden = await refusal(id);
  assert.match(hidden, /^404 /);
  assert.equal(hidden, await refusal(x.newId('msg')));
  assert.deepEqual(await urlsOf(x.phone, id), [TENTS]);
});

test('links.private: a page that was read for one device alone has a card there and nowhere else', async (t) => {
  const x = await lab(t);
  const mac = await x.add('mac');
  const id = x.say(x.g.thread(), TENTS);
  await x.read(TENTS, { privateTo: x.phone.id, withPictures: true });
  assert.deepEqual(await linksOf(mac, id), []);
  const [own] = await linksOf(x.phone, id);
  assert.equal(own?.url, TENTS);
  assert.equal((await mac.raw('GET', `/blobs/${own?.picture ?? ''}`)).status, 404);
  // Once a shared talk has it too, it is no secret any more.
  await x.read(TENTS, { isKept: true });
  assert.deepEqual(await urlsOf(mac, id), [TENTS]);
  assert.deepEqual(await urlsOf(x.phone, id), [TENTS]);
});

test('links.private: a card of nobody is made for nobody', async (t) => {
  const x = await lab(t);
  await x.read(TENTS, { privateTo: null });
  assert.deepEqual(await linksOf(x.phone, x.say(x.g.thread(), TENTS)), []);
});

test('links.private: what a private talk does takes no card from a page that all may know of', async (t) => {
  const x = await lab(t);
  const mac = await x.add('mac');
  const id = x.say(x.g.thread(), TENTS);
  await x.read(TENTS);
  x.g.host.store.tx((tx) => {
    const run = finished(x.newId, tx, { bot: 'primary', space: 'work', privateTo: x.phone.id });
    const now = x.g.clock.now();
    tx.prepare(
      `INSERT INTO steps (id, run_id, n, kind, tool, operation, labels, status, started_at, ended_at, created_at)
       VALUES (?, ?, 1, 'tool', 'web_fetch', 'fetch', ?, 'done', ?, ?, ?)`,
    ).run([x.newId('stp'), run, JSON.stringify(NO_LABELS), now, now, now]);
  });
  await x.read(TENTS, { privateTo: x.phone.id, isKept: true });
  assert.deepEqual(await urlsOf(mac, id), [TENTS]);
  assert.deepEqual(await urlsOf(x.phone, id), [TENTS]);
});

test('links.life: a card and the right to its pictures end after a day, and with the device', async (t) => {
  const x = await lab(t);
  await x.read(TENTS, { withPictures: true });
  const id = x.say(x.g.thread(), TENTS);
  const [card] = await linksOf(x.phone, id);
  const picture = async (): Promise<number> =>
    (await x.phone.raw('GET', `/blobs/${card?.picture ?? ''}`)).status;
  const rights = (): number => x.g.rows("SELECT key FROM meta WHERE key GLOB 'link_picture:*'").length;
  assert.deepEqual([await picture(), rights()], [200, 2]);
  x.g.host.store.tx((tx) => forgetUploadsOf(tx, x.phone.id));
  assert.deepEqual([await picture(), rights()], [404, 0]);
  await linksOf(x.phone, id);
  assert.deepEqual([await picture(), rights()], [200, 2]);
  await x.g.clock.advance(DAY_MS);
  assert.deepEqual(await linksOf(x.phone, id), []);
  assert.equal(await picture(), 404);
  x.g.host.store.tx((tx) => forgetUploads(tx, x.g.clock.now()));
  assert.equal(rights(), 0);
});

test('links.off: with no reader of pages, or a broken one, a message has no cards and no error', async (t) => {
  const none = await paired(t);
  const say = (g: typeof none.g): string => {
    const id = idMaker(g.clock)('msg');
    const about = { role: 'bot', source: 'bot', origin: 'agent' } as const;
    const threadId = g.thread();
    g.host.store.tx((x) => x.putMessage({ id, threadId, ...about, blocks: [{ type: 'text', text: TENTS }] }));
    return id;
  };
  assert.deepEqual(await linksOf(none.phone, say(none.g)), []);
  const broken = fakeModule('web', {
    work: () => Promise.reject(new Error('broken')),
    wire: (h) => h.provide('linkCards', { of: () => assert.fail('its module is off') }),
  });
  const off = await paired(t, { modules: [broken] });
  assert.deepEqual(await linksOf(off.phone, say(off.g)), []);
});
