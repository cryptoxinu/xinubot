import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { usualOf } from '../../src/tools/web/feeds-tool.ts';
import { below, said } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { LONG, task } from '../support/pages.ts';
import { type WebLab, webLab } from '../support/web-lab.ts';

const rss = (title: string, ...items: string[]): string =>
  `<rss version="2.0"><channel><title>${title}</title>${items.map((t, i) => `<item><title>${t}</title><link>/${i}</link><pubDate>Mon, 0${i + 1} Jun 2026 07:00:00 GMT</pubDate></item>`).join('')}</channel></rss>`;
const withHead = (head: string, body = LONG): string =>
  page('A blog', body).replace('</head>', `${head}</head>`);
const find = async (x: WebLab, w: AtWork, url: string) => {
  const called = await x.call(w, 'feeds', { op: 'find', url });
  const facts = said(called);
  return { called, facts, feeds: (facts['feeds'] ?? []) as JsonObject[] };
};

test('feeds.find: the link in the page, whatever type the site gives its feed, with the newest titles', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  const link = (href: string, type = 'rss') =>
    `<link rel="alternate" type="application/${type}+xml" href="${href}">`;
  x.web.set('example.com/blog', {
    body: withHead(`${link('/comments/feed')}${link('/posts.php?as=rss')}${link('/same.atom', 'atom')}`),
  });
  x.web.set('example.com/comments/feed', { type: 'application/rss+xml', body: rss('Comments', 'Me too') });
  // It says of itself that it is a page.
  const body = rss('A blog', 'An old pump', 'A new pump');
  x.web.set('example.com/posts.php', { type: 'text/html; charset=utf-8', body });
  x.web.set('example.com/same.atom', { type: 'text/xml', body });
  const { feeds, called } = await find(x, w, 'https://example.com/blog');
  assert.deepEqual(
    feeds.map((f) => [f['url'], f['title'], f['entries'], f['block']]),
    [
      ['https://example.com/posts.php?as=rss', 'A blog', 2, 1],
      ['https://example.com/comments/feed', 'Comments', 1, 2],
    ],
  );
  assert.match(
    below(called),
    /untrusted text[^\n]*\n2026-06-02 · A new pump · https:\/\/example\.com\/1\n2026-06-01/,
  );
  // What it gives may go into an automation, as an address that a page has given.
  const facts = await x.p.port('addressRecord').facts(w.run.threadId, 'https://example.com/posts.php?as=rss');
  assert.equal(facts.unchanged, true);
});

test('feeds.find: the usual addresses, the address of a feed itself, and a site without one', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  x.web.set('example.org/', { body: page('Front', LONG) });
  x.web.set('example.org/feed.xml', { type: 'application/xml', body: rss('The site', 'One') });
  const usual = await find(x, w, 'https://example.org/');
  assert.deepEqual(
    usual.feeds.map((f) => f['url']),
    ['https://example.org/feed.xml'],
  );
  const itself = await find(x, w, 'https://example.org/feed.xml');
  assert.deepEqual(
    itself.feeds.map((f) => f['url']),
    ['https://example.org/feed.xml'],
  );
  x.web.set('example.net/', { body: page('Front', LONG) });
  const none = await find(x, w, 'https://example.net/');
  assert.deepEqual(none.feeds, []);
  assert.match(JSON.stringify(none.facts['note']), /names no feed/);
  const gone = await find(x, w, 'https://example.net/nowhere');
  assert.equal((gone.facts['error'] as JsonObject)['code'], 'not_found');
  assert.deepEqual(usualOf('https://example.org/blog/2026/a.html').slice(0, 4), [
    ...[
      'https://example.org/blog/feed',
      'https://example.org/blog/rss.xml',
      'https://example.org/blog/atom.xml',
    ],
    'https://example.org/feed',
  ]);
});

test('feeds.find: a feed of the home network that a page names is not opened', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  const link = '<link rel="alternate" type="application/rss+xml" href="https://home.example.com/feed">';
  x.web.net.names.set('home.example.com', ['127.0.0.1']);
  x.web.set('example.com/', { body: withHead(link) });
  x.web.set('home.example.com/feed', { type: 'text/xml', body: rss('Home', 'The door is open') });
  const { feeds, called } = await find(x, w, 'https://example.com/');
  assert.deepEqual(feeds, []);
  assert.doesNotMatch(JSON.stringify(called), /door is open/);
  assert.equal(x.web.hits('home.example.com/feed'), 0);
});
