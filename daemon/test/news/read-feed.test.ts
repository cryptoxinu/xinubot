import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFeed, wordsOf } from '../../src/news/read-feed.ts';

const AT = 'https://example.org/blog/';
const DAY = Date.UTC(2026, 0, 5, 7);
const rss = (items: string, head = ''): string =>
  `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>A blog</title><link>/</link>${head}${items}</channel></rss>`;

test('read_feed.kinds: RSS, RDF, Atom and JSON Feed give the same entry', () => {
  const entry = {
    id: 'one',
    title: 'A new pump',
    url: 'https://example.org/a',
    at: DAY,
    summary: 'It is quiet.',
  };
  const atom = (p: string): string =>
    `<${p}feed xmlns${p === '' ? '' : ':a'}="http://www.w3.org/2005/Atom"><${p}title>A blog</${p}title><${p}entry><${p}id>one</${p}id><${p}title type="html">A &lt;b&gt;new&lt;/b&gt; pump</${p}title><${p}updated>2026-02-01T00:00:00Z</${p}updated><${p}published>2026-01-05T07:00:00Z</${p}published><${p}link rel="self" href="/no"/><${p}link href="/a"/><${p}content>Long.</${p}content><${p}summary>It is quiet.</${p}summary></${p}entry></${p}feed>`;
  const feeds = {
    rss: rss(
      '<item><title>A new pump</title><link>/a#top</link><guid isPermaLink="false">one</guid><pubDate>Mon, 05 Jan 2026 07:00:00 GMT</pubDate><description><![CDATA[<p>It is <i>quiet</i>.</p>]]></description></item>',
    ),
    rdf: '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>A blog</title></channel><item><title>A new pump</title><link>/a</link><dc:date>2026-01-05T07:00:00Z</dc:date><description>It is quiet.</description></item></rdf:RDF>',
    atom: atom(''),
    prefixed: atom('a:'),
    json: JSON.stringify({
      ...{ version: 'https://jsonfeed.org/version/1.1', title: 'A blog' },
      items: [
        {
          ...{ id: 'one', title: 'A new pump', url: '/a', date_published: '2026-01-05T07:00:00Z' },
          content_html: '<p>It is quiet.</p>',
        },
      ],
    }),
  };
  for (const [kind, text] of Object.entries(feeds)) {
    const got = readFeed(text, AT);
    assert.equal(got.title, 'A blog', kind);
    const { id, ...rest } = entry;
    assert.deepEqual(got.entries, [{ ...rest, ...(kind === 'rdf' ? {} : { id }) }], kind);
  }
});

test('read_feed.broken: what is broken is left out, and the rest counts', () => {
  const got = readFeed(
    rss(
      '<item><title>One & two</title><link>https://example.org/1</link><pubDate>yesterday or so</pubDate></item>' +
        '<item><title>Three&nbsp;&hellip;</title><link>javascript:alert(1)</link><pubDate>Lunes, 05 Jan 2026 07:00:00 CEST</pubDate></item>' +
        '<item><link>https://example.org/nothing</link></item>' +
        '<item><guid>https://example.org/4</guid><description>Only words, no title.</description><p>open',
    ),
    AT,
  );
  assert.deepEqual(
    got.entries.map((e) => [e.title, e.url, e.at]),
    [
      ['One & two', 'https://example.org/1', undefined],
      ['Three …', undefined, DAY],
      // It was cut off in the middle, and what it says was there before that.
      ['Only words, no title.', 'https://example.org/4', undefined],
    ],
  );
  for (const bad of ['<html><body>Hello</body></html>', '{"items":[]}', 'nothing', '', '{'])
    assert.throws(() => readFeed(bad, AT), { code: 'tool_failed' }, bad);
});

test('read_feed.hostile: nothing of a DOCTYPE is carried out, and a feed without an end has one here', () => {
  const bomb = `<!DOCTYPE rss [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;"><!ENTITY f SYSTEM "file:///etc/hosts">]>${rss('<item><title>&b; &f; x</title><link>/1</link></item>').replace('<?xml version="1.0"?>', '')}`;
  assert.equal(readFeed(bomb, AT).entries[0]?.title, '&b; &f; x');
  const many = rss('<item><title>One</title><link>/1</link></item>'.repeat(20_000));
  assert.equal(readFeed(many, AT).entries.length, 5000);
  const deep = rss(`<item><title>One</title><link>/1</link></item><item>${'<x>'.repeat(5000)}`);
  assert.equal(readFeed(deep, AT).entries.length, 1);
});

test('read_feed.time: a summary that is made to keep the reader busy takes no time', () => {
  const began = performance.now();
  for (const bait of ['<script ', '<style', '<a ', '</', '<!', '&#x', '<script></', '< '])
    for (let i = 0; i < 100; i++) wordsOf(bait.repeat(Math.ceil(20_000 / bait.length)), 100);
  // Where each start looks through all of the rest, this takes half a minute.
  assert.ok(performance.now() - began < 5000, `${performance.now() - began} ms`);
  assert.equal(wordsOf('<p>Quiet<script type="a">let x = 1;</script> pump</p>', 100), 'Quiet pump');
});
