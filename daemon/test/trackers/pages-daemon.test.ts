import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const tracker = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'tracker', operation, args });
const eur = (minor: number): JsonObject => ({ minor, currency: 'EUR' });

test('daemon.tracker_from_a_page: an automation keeps a price with the page that says it, and no price that the page does not say', async (t) => {
  const url = 'https://example.org/tent';
  const web = await startFixtureWeb(t);
  web.set('/tent', { body: page('The tent', LONG, 'The tent costs EUR 249.00 today.') });
  const d = await wholeDaemon(t, [], { web });
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const fields = [
    { name: 'what', type: 'text' },
    { name: 'price', type: 'money' },
  ];
  d.script.add(tracker('define', { collection: 'prices', fields, key: ['what'] }), says('It is there.'));
  assert.equal(await d.ask(await d.thread(), 'Keep a list of prices for me.'), 'succeeded');

  const app = automationApp(d.phone);
  const { ref } = await app.put(
    automation({
      ...{ name: 'What the tent costs', slug: 'tent-price', trigger: every('0 8 1 1 *') },
      prompt: `Read ${url} and keep its price in the tracker prices.`,
      ...{ tools: ['tracker', 'web_fetch'], why: 'A page has to be read.' },
      delivery: { space: 'personal', notify: 'inbox' },
    }),
  );
  await app.enable(ref);
  const put = (minor: number, source?: string): Turn =>
    tracker('upsert', {
      ...{ collection: 'prices', key: { what: 'Tent' }, values: { price: eur(minor) } },
      ...(source === undefined ? {} : { source }),
    });
  const read = call('web_fetch', { op: 'fetch', urls: [url] });
  const ended = () => d.rows('SELECT state FROM occurrences WHERE ended_at IS NOT NULL').length;
  const row = () => d.rows('SELECT id, data FROM records').map((r) => ({ ...r }))[0] ?? assert.fail('no row');
  const priceOf = (): unknown => (JSON.parse(String(row()['data'])) as JsonObject)['price'] ?? null;

  d.script.add(read, put(19_900), put(19_900, url), says('Noted.'));
  await app.run('tent-price');
  await until('the first run has ended', () => ended() === 1);
  assert.equal(priceOf(), null, 'a price that the page does not say, with its address and without');

  d.script.add(read, put(24_900, url), says('Noted.'));
  await app.run('tent-price');
  await until('the second run has ended', () => ended() === 2);
  d.script.check();
  assert.deepEqual(priceOf(), eur(24_900), d.lines.slice(-8).join(''));
  const { revisions } = (await d.phone.call('GET', `/records/${String(row()['id'])}/history`)) as unknown as {
    revisions: { evidence: { says: string; ref: string }[] }[];
  };
  assert.deepEqual(
    revisions[0]?.evidence.map((e) => [e.says, e.ref]),
    [['a page', url]],
    'the page of the row shows where the price is from',
  );
});
