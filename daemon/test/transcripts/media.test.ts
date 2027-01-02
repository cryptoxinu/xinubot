import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFeed } from '../../src/news/read-feed.ts';
import { readHtml } from '../../src/web/fetch/readable.ts';

const mediaIn = (head: string, body = '') =>
  readHtml(
    `<html><head><title>A film</title>${head}</head><body>${body}</body></html>`,
    'https://example.org/film/1',
  ).media;

test('page_media.words: tracks and the captions of a player come before the recording, those of a program last', () => {
  const player = {
    captions: {
      captionTracks: [
        {
          baseUrl: 'https://example.org/api/captions?v=1&lang=en&kind=asr',
          languageCode: 'en',
          kind: 'asr',
          name: { simpleText: 'a ] "b" }' },
        },
        { baseUrl: 'https://example.org/api/captions?v=1&lang=de', languageCode: 'de' },
        { baseUrl: 'javascript:alert(1)', languageCode: 'fr' },
        null,
      ],
    },
  };
  const found = mediaIn(
    `<script>var player = ${JSON.stringify(player)};</script>`,
    '<video src="/film.mp4"><track kind="captions" src="/film.vtt" srclang="en"><track kind="chapters" src="/no.vtt"></video>',
  );
  assert.deepEqual(found, [
    { is: 'words', url: 'https://example.org/film.vtt', language: 'en' },
    { is: 'words', url: 'https://example.org/api/captions?v=1&lang=de&fmt=vtt', language: 'de' },
    {
      is: 'words',
      url: 'https://example.org/api/captions?v=1&lang=en&kind=asr&fmt=vtt',
      language: 'en',
      byProgram: true,
    },
    { is: 'sound', url: 'https://example.org/film.mp4' },
  ]);
});

test("page_media.youtube: the captions of a video are found in the script of its player, a writer's before the program's", () => {
  const base = 'https://www.youtube.com/api/timedtext?v=aqz-KE-bpKQ&caps=asr&ei=x&lang=en';
  const player = {
    videoDetails: {
      videoId: 'aqz-KE-bpKQ',
      title: 'A film [4K] {remastered}',
      shortDescription: 'a "b" ]};',
    },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          {
            ...{ baseUrl: `${base}&kind=asr`, name: { runs: [{ text: 'English (auto-generated)' }] } },
            ...{ vssId: 'a.en', languageCode: 'en', kind: 'asr', isTranslatable: true, trackName: '' },
          },
          {
            ...{ baseUrl: `${base}&fmt=srv3`, name: { runs: [{ text: 'English ]' }] } },
            ...{ vssId: '.en', languageCode: 'en', isTranslatable: true, trackName: '' },
          },
        ],
        audioTracks: [{ captionTrackIndices: [0, 1] }],
        translationLanguages: [{ languageCode: 'de', languageName: { runs: [{ text: 'German' }] } }],
      },
    },
  };
  // The page writes `&` of an address in the script as a sign of JSON, and more code stands behind the object.
  const script = JSON.stringify(player).replaceAll('&', '\\u0026');
  assert.ok(script.includes('\\u0026lang=en') && !script.includes('&'));
  const { media } = readHtml(
    `<html><head><title>A film - YouTube</title></head><body><div id="player"></div><script nonce="x">var ytInitialPlayerResponse = ${script};var meta = document.createElement('meta');</script></body></html>`,
    'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
  );
  assert.deepEqual(media, [
    { is: 'words', url: `${base}&fmt=vtt`, language: 'en' },
    { is: 'words', url: `${base}&kind=asr&fmt=vtt`, language: 'en', byProgram: true },
  ]);
});

test('page_media.sound: a player, a link, the head of the page and what search engines read, each once', () => {
  const about = {
    '@type': 'PodcastEpisode',
    associatedMedia: { contentUrl: 'https://cdn.example.net/e1.mp3?x=1' },
  };
  const found = mediaIn(
    `<meta property="og:audio" content="https://cdn.example.net/e1.mp3?x=1"><script type="application/ld+json">${JSON.stringify(about)}</script>`,
    '<audio><source src="//cdn.example.net/e1.mp3?x=1"></audio><a href="/files/e1.m4a">Load</a><a href="/about">About</a><a href="http://example.org/plain.mp3">Old</a>',
  );
  assert.deepEqual(found, [
    { is: 'sound', url: 'https://cdn.example.net/e1.mp3?x=1' },
    { is: 'sound', url: 'https://example.org/files/e1.m4a' },
  ]);
  assert.equal(mediaIn('', '<p>Only words.</p>'), undefined);
  assert.equal(mediaIn('<script>x = {"captionTracks":[{"baseUrl":</script>'), undefined);
});

test('page_media.feed: an episode has its transcripts before its recording, in all three kinds of feeds', () => {
  const rss =
    '<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><item><title>One</title><enclosure url="/1.mp3" type="audio/mpeg" length="1"/><enclosure url="/1.jpg" type="image/jpeg"/><podcast:transcript url="/1.vtt" type="text/vtt"/></item><item><title>Two</title></item></channel></rss>';
  const media = [
    { is: 'words', url: 'https://example.org/1.vtt' },
    { is: 'sound', url: 'https://example.org/1.mp3' },
  ];
  const at = 'https://example.org/feed';
  assert.deepEqual(
    readFeed(rss, at).entries.map((e) => e.media),
    [media, undefined],
  );
  const atom =
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title><link href="/one"/><link rel="enclosure" type="audio/mpeg" href="/1.mp3"/></entry></feed>';
  assert.deepEqual(
    readFeed(atom, at).entries.map((e) => [e.url, e.media]),
    [['https://example.org/one', media.slice(1)]],
  );
  const json = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    items: [{ id: '1', title: 'One', attachments: [{ url: '/1.mp3', mime_type: 'audio/mpeg' }, { url: 7 }] }],
  });
  assert.deepEqual(readFeed(json, at).entries[0]?.media, media.slice(1));
});
