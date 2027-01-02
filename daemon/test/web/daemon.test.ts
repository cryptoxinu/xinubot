import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { PageCards } from '../../src/web/link-cards.ts';
import { signed } from '../support/engine-start.ts';
import { FakeSearch, hit } from '../support/fake-search.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const SEARCH = call('web_search', { op: 'search', query: 'light tents' });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('daemon.web: the started daemon searches, reads and cites, and says nothing of it in its log', async (t) => {
  const web = await startFixtureWeb(t);
  const search = new FakeSearch(web);
  const found = { ...hit(1), url: 'https://example.org/tents', title: 'Light tents' };
  search.answers('tavily', [found]);
  web.set('/tents', { body: page('Light tents', LONG) });
  const turns = [
    SEARCH,
    call('web_fetch', { op: 'fetch', urls: [found.url] }),
    says('They keep you dry [s1], and one is blue [s9].'),
  ];
  const d = await wholeDaemon(t, turns, { web, secrets: { 'provider.tavily': 'a-key-of-tavily' } });
  d.store.tx((tx) =>
    signed(tx, { kind: 'provider_entry', key: 'personal/tavily', value: { kind: 'search' }, at: Date.now() }),
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Which tent is light?'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.deepEqual(
    d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' ORDER BY id").map((s) => Object.values(s)),
    [
      ['web_search', 'done'],
      ['web_fetch', 'done'],
    ],
  );
  assert.match(d.script.seen.map(textOf).join(''), /A tent keeps you dry/);
  const [said] = d.rows("SELECT id, blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1");
  assert.match(String(said?.['blocks']), /\(https:\/\/example\.org\/tents\)/);
  assert.match(String(said?.['blocks']), /source not found/);
  assert.equal(web.hits('example.org/tents'), 1);
  // The app is given the card of the page by the message alone, and nothing goes out for it.
  await (d.host.port('linkCards') as PageCards).done();
  const before = web.asked.length;
  const links = await d.phone.call('GET', `/messages/${String(said?.['id'])}/links`);
  const [card, ...more] = links['cards'] as JsonObject[];
  assert.deepEqual([card?.['url'], card?.['title'], more], [found.url, 'Light tents', []]);
  assert.equal(web.asked.length, before);
  // Hosts and sizes, and neither a path nor a question nor a key.
  const log = readFileSync(join(d.root, 'logs', 'egress.jsonl'), 'utf8');
  assert.match(log, /"host":"example\.org"/);
  for (const text of [log, d.lines.join('')]) assert.doesNotMatch(text, /tents|light|a-key-of/i);
});

test('daemon.web: with the module broken both tools say so, and the daemon serves', async (t) => {
  const web = await startFixtureWeb(t);
  const turns = [
    SEARCH,
    call('web_fetch', { op: 'fetch', urls: ['https://example.org/'] }),
    says('I cannot look it up.'),
  ];
  const d = await wholeDaemon(t, turns, { web, broken: 'web' });
  assert.equal(
    await d.ask(await d.thread(), 'Which tent is light?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual(
    d.rows("SELECT tool, status FROM steps WHERE kind = 'tool' ORDER BY id").map((s) => Object.values(s)),
    [
      ['web_search', 'failed'],
      ['web_fetch', 'failed'],
    ],
  );
  assert.equal(
    d.script.seen
      .map(textOf)
      .join('')
      .match(/tool_failed/g)?.length,
    3,
    'one, and then both',
  );
  assert.equal(web.asked.length, 0);
});
