import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Engine } from '../../src/engine/engine.ts';
import type { Helper } from '../../src/helper/client.ts';
import { transcriptsModule } from '../../src/transcripts/module.ts';
import { below, refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { LONG, task } from '../support/pages.ts';
import { type WebLab, webLab } from '../support/web-lab.ts';
import { Ears, type Speech } from './ears.ts';

const VTT =
  'WEBVTT\n\n00:07.000 --> 00:09.000\nThe pump is quiet.\n\n12:34.000 --> 12:36.000\nIt costs 900 euros.';
const TALK: Speech = {
  length: 60,
  lines: [
    [2, 5, 'Good morning.'],
    [20, 24, 'The river rose by two metres.'],
  ],
};
const SOUND = { type: 'audio/mpeg', body: 'ID3 made up' };

async function lab(t: TestContext, speech: Speech | (() => Speech) = TALK) {
  const ears = new Ears(speech);
  const call = (method: string, params: JsonObject) =>
    method === 'media.hear' ? ears.hear(params) : Promise.reject(new Error(method));
  const x = await webLab(t, {
    wire: (h) => h.provide('helper', { call } as unknown as Helper),
    more: (root) => [transcriptsModule({ folder: root })],
  });
  return { x, ears, w: await task(x) };
}
const link = async (x: WebLab, w: AtWork, args: JsonObject) => {
  const called = await x.call(w, 'transcript', { op: 'link', ...args });
  return { called, facts: said(called), text: below(called) };
};
const textIn = (facts: JsonObject, key: string): string => {
  const v = facts[key];
  return typeof v === 'string' ? v : assert.fail(`${key} is no text`);
};
const film = (inside: string): string => page('A film', LONG).replace('</main>', `${inside}</main>`);

test('transcript.link: the captions of a page, with their times, and nobody has to listen', async (t) => {
  const { x, ears, w } = await lab(t);
  x.web.set('example.com/film', {
    body: film(
      '<video src="/f.mp4"><track src="/de.vtt" srclang="de"><track src="/en.vtt" srclang="en"></video>',
    ),
  });
  x.web.set('example.com/en.vtt', { type: 'text/vtt', body: VTT });
  x.web.set('example.com/de.vtt', { type: 'text/vtt', body: VTT.replace('quiet', 'leise') });
  const { facts, text, called } = await link(x, w, { url: 'https://example.com/film', language: 'en-GB' });
  assert.deepEqual(
    [facts['status'], facts['words'], facts['language'], facts['until']],
    ['ok', 'captions', 'en', '12:34'],
  );
  assert.match(text, /untrusted text[^\n]*\n\[0:07\] The pump is quiet\.\n\[12:34\] It costs 900 euros\./);
  assert.equal(called.labels?.untrusted, true);
  assert.deepEqual([ears.calls, x.web.hits('example.com/f.mp4')], [[], 0]);
  const later = await link(x, w, { url: 'https://example.com/film', language: 'en', from: '0:08' });
  assert.match(later.text, /\n\[12:34\]/);
  assert.doesNotMatch(later.text, /quiet/);
  assert.equal(x.web.hits('example.com/en.vtt'), 1, 'it is read on from what is kept');
});

test('transcript.link: a feed gives the newest episode or the one that is meant, by its transcript', async (t) => {
  const { x, ears, w } = await lab(t);
  const item = (title: string, day: number, inside: string): string =>
    `<item><title>${title}</title><link>/e/${day}</link><pubDate>Mon, 0${day} Jun 2026 07:00:00 GMT</pubDate>${inside}</item>`;
  const spoken = (n: number): string =>
    `<enclosure url="/${n}.mp3" type="audio/mpeg"/><podcast:transcript url="/${n}.vtt" type="text/vtt"/>`;
  x.web.set('example.org/pod.xml', {
    type: 'application/rss+xml',
    body: `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel>${item('Heat pumps in old houses', 1, spoken(1))}${item('A walk in the rain', 3, spoken(3))}${item('Only text', 5, '')}</channel></rss>`,
  });
  x.web.set('example.org/1.vtt', { type: 'text/vtt', body: VTT });
  x.web.set('example.org/3.vtt', {
    type: 'application/x-subrip',
    body: '1\n00:00:01,000 --> 00:00:02,000\nIt rains.',
  });
  const url = 'https://example.org/pod.xml';
  const newest = await link(x, w, { url });
  assert.deepEqual(
    [newest.facts['title'], newest.facts['otherEpisodes']],
    ['A walk in the rain', ['Heat pumps in old houses']],
  );
  assert.match(newest.text, /\[0:01\] It rains\./);
  assert.equal(
    (await link(x, w, { url, episode: 'the one about old houses' })).facts['title'],
    'Heat pumps in old houses',
  );
  const none = await link(x, w, { url, episode: 'bread' });
  assert.equal(none.facts['status'], 'none');
  assert.deepEqual(none.facts['otherEpisodes'], ['Heat pumps in old houses', 'A walk in the rain']);
  // The page of an episode offers nothing by itself, and its feed does.
  x.web.set('example.org/e/1', {
    body: page('Episode', LONG).replace(
      '</head>',
      '<link rel="alternate" type="application/rss+xml" href="/pod.xml"></head>',
    ),
  });
  assert.match((await link(x, w, { url: 'https://example.org/e/1' })).text, /The pump is quiet/);
  assert.deepEqual(ears.calls, []);
});

test('transcript.link: a recording without words is brought once and written down here, piece by piece', async (t) => {
  // A sentence every twenty seconds for two hours, and one across the edge of the first piece.
  const lines = Array.from({ length: 360 }, (_, i): [number, number, string] => [
    ...([i * 20 + 1, i * 20 + 9] as const),
    `This is sentence ${i} of a long talk, and it says a little more than it would have to say.`,
  ]);
  lines[14] = [296, 303, 'This one stands across the edge.'];
  const { x, ears, w } = await lab(t, { length: 7200, lines });
  x.web.set('example.com/talk', { body: film('<audio src="https://example.net/get?id=7"></audio>') });
  x.web.set('example.net/get', SOUND);
  let from: string | undefined;
  let whole = '';
  for (let n = 0; n < 9; n++) {
    const { facts, text } = await link(x, w, {
      url: 'https://example.com/talk',
      ...(from === undefined ? {} : { from }),
    });
    assert.deepEqual([facts['words'], facts['length']], ['heard by this Mac', '2:00:00']);
    whole += text;
    if (facts['next'] === undefined) break;
    from = textIn(facts, 'next');
  }
  for (const [, , text] of lines) assert.equal(whole.split(text).length, 2, text);
  assert.doesNotMatch(whole, /This -/, 'what was cut at the edge is heard again');
  assert.equal(x.web.hits('example.net/get'), 1);
  assert.ok(ears.calls.length >= 24 && ears.calls.length <= 32, String(ears.calls.length));
  assert.equal(ears.calls[1]?.from, 296_000);
});

test('transcript.link: a stop takes hold between two pieces', async (t) => {
  const { x, ears, w } = await lab(t, { length: 3600, lines: [[1, 2, 'Hello.']] });
  x.web.set('example.com/a.mp3', SOUND);
  const begun = Promise.withResolvers<void>();
  const goes = Promise.withResolvers<void>();
  ears.before = () => {
    begun.resolve();
    return goes.promise;
  };
  const called = x
    .call(w, 'transcript', { op: 'link', url: 'https://example.com/a.mp3' })
    .catch((e: unknown) => e);
  await begun.promise;
  (x.p.port('engine') as Engine).cancel(w.run.id, 'owner');
  goes.resolve();
  await called;
  assert.equal(ears.calls.length, 1);
});

test('transcript.link: the model of a language waits for a yes, and is loaded after it', async (t) => {
  const { x, ears, w } = await lab(t);
  x.web.set('example.com/a.mp3', SOUND);
  const url = 'https://example.com/a.mp3';
  const asks = await link(x, w, { url, language: 'de-DE' });
  assert.equal(asks.facts['status'], 'needs_yes');
  assert.match(textIn(asks.facts, 'note'), /Ask the owner once/);
  assert.match((await link(x, w, { url, language: 'de-DE', load: true })).text, /two metres/);
  assert.equal((await link(x, w, { url, language: 'tlh' })).facts['status'], 'none');
  assert.deepEqual(
    ears.calls.map((c) => c.load),
    [undefined, true, undefined],
  );
  assert.equal(x.web.hits('example.com/a.mp3'), 1);
});

test('transcript.link: what a site does not give out is said in a line with what works instead', async (t) => {
  const { x, w } = await lab(t, () => ({ length: 0, lines: [] }));
  x.web.set('example.com/article', { body: page('An article', LONG) });
  x.web.set('example.com/closed', { status: 403, body: 'no' });
  x.web.set('example.com/empty', {
    body: film('<script>p = {"captionTracks":[{"baseUrl":"https://example.com/c?v=1"}]}</script>'),
  });
  x.web.set('example.com/c', { type: 'text/vtt', body: ' ' });
  x.web.set('example.com/page.mp3', { body: page('Sign in', LONG) });
  x.web.set('example.com/broken.mp3', SOUND);
  const seen: Record<string, RegExp> = {
    article: /read it with web_fetch/,
    closed: /does not give this page/,
    empty: /names captions and does not give them/,
    'page.mp3': /this is no recording/,
    'broken.mp3': /no sound in it that this Mac can read/,
    gone: /no such page/,
  };
  for (const [path, why] of Object.entries(seen)) {
    const { facts } = await link(x, w, { url: `https://example.com/${path}` });
    assert.equal(facts['status'], 'none', path);
    assert.match(textIn(facts, 'note'), why, path);
    assert.match(textIn(facts, 'note'), /What works instead: the owner sends the file/, path);
  }
});

test('transcript.link: a transcript without times is named, and may then be read as a page', async (t) => {
  const { x, w } = await lab(t);
  x.web.set('example.org/pod.xml', {
    type: 'text/xml',
    body: '<rss version="2.0"><channel><item><title>One</title><podcast:transcript url="https://words.example.net/1" type="text/html"/></item></channel></rss>',
  });
  x.web.net.names.set('words.example.net', x.web.net.names.get('example.net') ?? []);
  x.web.set('words.example.net/1', { body: page('Words', LONG) });
  const { facts } = await link(x, w, { url: 'https://example.org/pod.xml' });
  assert.deepEqual([facts['status'], facts['transcript']], ['without_times', 'https://words.example.net/1']);
  assert.equal(
    (await x.p.port('addressRecord').facts(w.run.threadId, 'https://words.example.net/1')).unchanged,
    true,
  );
});

test('transcript.link: a recording of the home network that a page names is not brought', async (t) => {
  const { x, ears, w } = await lab(t);
  x.web.net.names.set('home.example.com', ['127.0.0.1']);
  x.web.set('home.example.com/door.mp3', SOUND);
  x.web.set('example.com/film', { body: film('<audio src="https://home.example.com/door.mp3"></audio>') });
  const called = await x.call(w, 'transcript', { op: 'link', url: 'https://example.com/film' });
  assert.doesNotMatch(words(called), /two metres/);
  assert.deepEqual([ears.calls, x.web.hits('home.example.com/door.mp3')], [[], 0]);
});

test('transcript.file: a recording in the workspace is written down, and what is none is named', async (t) => {
  let speech = TALK;
  const { x, w } = await lab(t, () => speech);
  await x.placed(w, 'memo.m4a', 'made up', { origin: 'owner' });
  const called = await x.call(w, 'transcript', { op: 'file', file: 'memo.m4a' });
  assert.deepEqual([said(called)['words'], said(called)['length']], ['heard by this Mac', '1:00']);
  assert.match(below(called), /\[0:02\] Good morning\. The river rose by two metres\./);
  assert.equal(called.labels?.untrusted, true, 'what somebody says in it is data');
  refusedWith(
    await x.call(w, 'files', { op: 'read', path: 'memo.m4a' }),
    'invalid_argument',
    /the tool transcript/,
  );
  speech = { length: 0, lines: [] };
  refusedWith(
    await x.call(w, 'transcript', { op: 'file', file: 'memo.m4a' }),
    'invalid_file',
    /\.m4a, \.mp3 or \.wav/,
  );
});
