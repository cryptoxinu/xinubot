import assert from 'node:assert/strict';
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AD_LIST_URL, AdList, checkList } from '../../src/browser/ad-list.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { scratch } from '../support/fake-network.ts';

const SURE = ['doubleclick.net', 'googlesyndication.com', 'adnxs.com'];
/** An invented list. */
const listOf = (n: number, more: string[] = SURE): string =>
  ['# Title: a list', '', ...more, ...Array.from({ length: n }, (_, i) => `ads${i}.example`)].join('\n');
const GOOD = listOf(20_000);
const DAY = 24 * 60 * 60_000;

test('ads.list: only a whole list of advertising is taken', () => {
  const fault = (text: string): string | null => {
    const c = checkList(text);
    return 'fault' in c ? c.fault : null;
  };
  assert.equal(fault(GOOD), null);
  assert.equal(fault(listOf(19_000)), 'too few names');
  assert.equal(fault(listOf(500_001)), 'too many names');
  assert.equal(fault(`${GOOD}\n${'#'.repeat(10 * 1024 * 1024)}`), 'too large');
  assert.equal(fault(listOf(20_000, SURE.slice(1))), 'known advertising is missing');
  for (const line of [
    '<html>',
    '0.0.0.0 ads.example',
    'localhost',
    '*.ads.example',
    'com',
    'ads..example',
    'a b.example',
  ])
    assert.equal(fault(`${GOOD}\n${line}`), 'a line that is no host', line);
  for (const needed of ['google.com', 'cloudflare.com', 'x.com'])
    assert.equal(fault(`${GOOD}\n${needed}`), 'it names a host that is needed', needed);
});

test('ads.list: fetched once a week with nothing about the owner, and the last good one stays', async (t) => {
  const clock = new FakeClock();
  const file = join(scratch(t), 'lists', 'ads.txt');
  const asked: Ask[] = [];
  let next: Partial<Got> | Error = { status: 200, body: Buffer.from(GOOD) };
  const http = {
    ask: (a: Ask): Promise<Got> => {
      asked.push(a);
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ status: 200, headers: {}, body: Buffer.alloc(0), ...next });
    },
  };
  const signal = new AbortController().signal;
  const list = new AdList({ file, clock, http: () => http });
  list.load();
  assert.deepEqual([list.state.good, list.has('doubleclick.net')], [false, false]);
  await Promise.all([list.refresh(signal), list.refresh(signal)]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.url.href, AD_LIST_URL.href);
  assert.deepEqual(
    [asked[0].headers, asked[0].body, asked[0].asker],
    [undefined, undefined, { credentialId: 'ad_list' }],
  );
  assert.deepEqual([list.state.good, list.state.fault], [true, null]);
  // A name covers what is below it, and nothing beside it.
  for (const host of ['doubleclick.net', 'ad.g.doubleclick.net', 'ads7.example'])
    assert.ok(list.has(host), host);
  for (const host of ['notdoubleclick.net', 'net', 'example', 'doubleclick.net.example'])
    assert.ok(!list.has(host), host);

  await clock.advance(6 * DAY);
  await list.refresh(signal);
  assert.equal(asked.length, 1);
  await clock.advance(2 * DAY);
  next = { status: 200, body: Buffer.from('<html>sorry</html>') };
  await list.refresh(signal);
  assert.equal(asked.length, 2);
  assert.deepEqual(
    [list.state.good, list.state.fault, list.has('ads7.example')],
    [true, 'a line that is no host', true],
  );
  assert.equal(readFileSync(file, 'utf8'), GOOD);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  // It is not asked again at once, and it tries again later.
  await list.refresh(signal);
  assert.equal(asked.length, 2);
  await clock.advance(DAY);
  next = new Error('no network');
  await list.refresh(signal);
  assert.deepEqual([asked.length, list.state.good, list.state.fault], [3, true, 'it could not be fetched']);

  // After a restart the file counts, with its own date. One that was spoilt counts for nothing.
  utimesSync(file, new Date(clock.now()), new Date(clock.now()));
  const again = new AdList({ file, clock, http: () => http });
  again.load();
  assert.ok(again.has('ads7.example'));
  await again.refresh(signal);
  assert.equal(asked.length, 3);
  writeFileSync(file, 'ads7.example');
  const spoilt = new AdList({ file, clock, http: () => http });
  spoilt.load();
  assert.deepEqual([spoilt.state.good, spoilt.has('ads7.example')], [false, false]);
});
