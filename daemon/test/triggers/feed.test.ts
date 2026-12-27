import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { feedItems } from '../../src/scheduler/triggers/feed.ts';
import { fieldsOf, passes } from '../../src/scheduler/triggers/values.ts';

const BASE = 'https://example.com/releases/feed.xml';
const ATOM = 'http://www.w3.org/2005/Atom';

test('event_source.feed: Atom names, alternate links and dates come from the entry itself', () => {
  const atom = `<a:feed xmlns:a="http://www.w3.org/2005/Atom">
    <a:title>All releases</a:title>
    <a:entry>
      <a:id> urn:release:7 </a:id>
      <a:title>Version <![CDATA[7]]></a:title>
      <a:link rel="enclosure" href="/download"/>
      <a:link rel="alternate" href="7"/>
      <a:published>2026-12-26T00:00:00Z</a:published>
      <a:source><a:id>other</a:id><a:title>Other title</a:title></a:source>
    </a:entry>
    <a:entry><a:id>8</a:id><a:link href="file:///not-a-page"/></a:entry>
  </a:feed>`;
  assert.deepEqual(
    feedItems(atom, BASE).map((entry) => entry.json),
    [
      {
        id: 'urn:release:7',
        title: 'Version 7',
        url: 'https://example.com/releases/7',
        publishedAt: '2026-12-26T00:00:00Z',
      },
      { id: '8' },
    ],
  );
});

test('event_source.feed: equivalent Atom namespaces give the same baseline across reads', () => {
  const mixed = `<a:feed xmlns:a="${ATOM}" xmlns:b="${ATOM}">
    <a:entry xmlns:a="urn:other"><a:id>foreign</a:id></a:entry>
    <entry xmlns="${ATOM}">
      <id xmlns="">foreign</id><b:id>one</b:id>
      <a:title xmlns:a="urn:other">Ignored</a:title><title>First</title>
      <link xmlns="urn:other" href="/wrong"/><a:link href="/one"/>
      <p:published xmlns:p="${ATOM}">2026-12-26T00:00:00Z</p:published>
    </entry>
    <b:entry><a:id>two</a:id></b:entry>
  </a:feed>`;
  const uniform = `<feed xmlns="${ATOM}">
    <entry><id>one</id><title>First</title><link href="/one"/><published>2026-12-26T00:00:00Z</published></entry>
    <entry><id>two</id></entry>
  </feed>`;
  const baseline = feedItems(mixed, BASE);
  assert.deepEqual(
    baseline.map((entry) => entry.json),
    [
      { id: 'one', title: 'First', url: 'https://example.com/one', publishedAt: '2026-12-26T00:00:00Z' },
      { id: 'two' },
    ],
  );
  assert.deepEqual(feedItems(uniform, BASE), baseline);
});

test('event_source.feed: URL filters see the base in scope for each Atom alternate link', () => {
  const body = `<feed xmlns="${ATOM}" xml:base="../news/">
    <entry xml:base="issues/"><id>one</id><link xml:base="special/" href="1#top"/></entry>
    <entry xml:base="https://other.example/posts/"><link href="2"/></entry>
    <entry><link href="3"/></entry>
  </feed>`;
  const items = feedItems(body, BASE);
  const urls = [
    'https://example.com/news/issues/special/1',
    'https://other.example/posts/2',
    'https://example.com/news/3',
  ];
  assert.equal(items.length, urls.length);
  for (const [i, entry] of items.entries()) {
    const value = urls[i];
    assert.ok(value);
    assert.ok(passes([{ field: 'url', op: 'equals', value }], fieldsOf(entry)));
  }
});

test('event_source.feed: an unusable base cannot turn a relative link into a different identity', () => {
  const body = `<feed xmlns="${ATOM}" xml:base="https://[">
    <entry><id>one</id><link href="relative"/></entry>
    <entry><id>two</id><link href="https://example.com/two"/></entry>
    <entry xml:base="https://name@example.com/"><id>three</id><link href="private"/></entry>
  </feed>`;
  assert.deepEqual(
    feedItems(body, BASE).map((entry) => entry.json),
    [{ id: 'one' }, { id: 'two', url: 'https://example.com/two' }, { id: 'three' }],
  );
});

test('event_source.feed: filters see the whole title beyond character 400', () => {
  const prefix = 'x'.repeat(400);
  const title = `${prefix}needle`;
  for (const body of [
    `<feed xmlns="${ATOM}"><entry><id>one</id><title>${title}</title></entry></feed>`,
    `<rss><channel><item><guid>one</guid><title>${title}</title></item></channel></rss>`,
    JSON.stringify({ version: 'https://jsonfeed.org/version/1', items: [{ id: 'one', title }] }),
  ]) {
    const [entry] = feedItems(body, BASE);
    assert.ok(entry);
    const fields = fieldsOf(entry);
    assert.ok(passes([{ field: 'title', op: 'contains', value: 'needle' }], fields));
    assert.equal(passes([{ field: 'title', op: 'equals', value: prefix }], fields), false);
  }
});

test('event_source.feed: no partial entries from an invalid or oversized response', () => {
  const entry = '<entry><id>one</id></entry>';
  for (const body of [
    '',
    '<html><body>Unavailable</body></html>',
    '<rss/>',
    '<feed xmlns="urn:other"/>',
    '<a:feed/>',
    '<!DOCTYPE feed><feed/>',
    `<feed>${entry}<entry><title>No identity</title></entry></feed>`,
    `<feed>${entry}<entry><id>&unknown;</id></entry></feed>`,
    `<feed>${entry.repeat(501)}</feed>`,
    `<feed>${'<x>'.repeat(32)}${'</x>'.repeat(32)}</feed>`,
    `<feed>${' '.repeat(512_000)}</feed>`,
    '{"items":[]}',
    '{"version":"https://jsonfeed.org/version/1","items":[{"id":"one"},null]}',
    '{"version":"https://jsonfeed.org/version/1","items":[',
  ])
    assert.throws(
      () => feedItems(body, BASE),
      (e) => e instanceof XinuError && e.details?.['reason'] === 'page_unread',
    );
});
