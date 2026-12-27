import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { feedItems } from '../../src/scheduler/triggers/feed.ts';

const BASE = 'https://example.com/releases/feed.xml';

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

test('event_source.feed: no partial entries from an invalid or oversized response', () => {
  const entry = '<entry><id>one</id></entry>';
  for (const body of [
    '',
    '<html><body>Unavailable</body></html>',
    '<rss/>',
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
