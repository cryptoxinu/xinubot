import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import origins from '../../src/sources/origins.json' with { type: 'json' };
import { WebCache } from '../../src/web/cache.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Extractor } from '../../src/web/fetch/extractor.ts';
import { PageFetcher } from '../../src/web/fetch/pipeline.ts';
import { Http } from '../../src/web/http.ts';
import { type ReviewedOrigin, addressOf, checkRows, reviewedSources } from '../../src/web/reviewed.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { scratch } from '../support/fake-network.ts';
import { redirect, startFixtureWeb } from '../support/fixture-web.ts';
import { codeIs } from '../support/temp-store.ts';

const ROW: ReviewedOrigin = {
  ...{ name: 'forecast', origin: 'https://example.com', path: '/v1/{place}/days' },
  fields: {
    place: { type: 'one_of', values: ['north', 'south'] },
    lat: { type: 'number', min: -90, max: 90, decimals: 1 },
    days: { type: 'integer', min: 1, max: 7, optional: true },
    from: { type: 'date', min: '2026-01-01', max: '2030-01-01', optional: true },
  },
};

test('origins.file: it ships with no row, and every row must be a fixed place on the web', () => {
  assert.deepEqual(origins, []);
  assert.equal(checkRows([ROW]).size, 1);
  for (const more of [
    { origin: 'http://example.com' },
    { origin: 'https://example.com/x' },
    { origin: 'https://sam:pw@example.com' },
    { path: 'v1' },
    { path: '/../x' },
    { path: '/{other}' },
    { path: '/x?y=1' },
    { name: 'A b' },
  ])
    assert.throws(() => checkRows([{ ...ROW, ...more }]), codeIs('invalid_argument'), JSON.stringify(more));
  assert.throws(() => checkRows([ROW, ROW]), codeIs('invalid_argument'));
});

test('origins.fields: nothing but what the row allows gets into the address', () => {
  assert.equal(
    addressOf(ROW, { place: 'north', lat: 48.1, days: 3, from: '2026-12-24' }).href,
    'https://example.com/v1/north/days?lat=48.1&days=3&from=2026-12-24',
  );
  const right = { place: 'north', lat: 48 };
  assert.equal(addressOf(ROW, right).href, 'https://example.com/v1/north/days?lat=48.0');
  for (const wrong of [
    { ...right, note: 'x' },
    { ...right, constructor: 'x' },
    { place: 'north' },
    { ...right, place: '../../x' },
    { ...right, lat: 91 },
    { ...right, lat: 48.137 },
    { ...right, lat: Number.NaN },
    { ...right, lat: '48' },
    { ...right, days: 2.5 },
    { ...right, from: '2026-13-40' },
    { ...right, from: '2025-12-31' },
  ])
    assert.throws(() => addressOf(ROW, wrong), codeIs('policy_blocked'), JSON.stringify(wrong));
});

test('origins.ask: with the guards of a page, and with the name of its row in the log', async (t) => {
  const web = await startFixtureWeb(t);
  const clock = new FakeClock();
  const path = join(scratch(t), 'egress.jsonl');
  const log = new EgressLog({ path, clock, room: () => undefined });
  const dialer = new Dialer({ net: web.net, clock, log, paused: () => false });
  t.after(() => log.close());
  const none = (): never => assert.fail('a reviewed source needs no thread and keeps nothing');
  const pages = new PageFetcher({
    http: new Http({ dialer: () => dialer, clock, ca: web.ca }),
    ...{
      cache: new WebCache({ store: none, blobs: none, clock }),
      clock,
      extractor: new Extractor({ clock, records: null }),
    },
  });
  const sources = reviewedSources(pages, [ROW]);
  const signal = new AbortController().signal;
  const ask = (lat: number) => sources.ask('forecast', { place: 'north', lat }, signal);
  web.set('/v1/north/days?lat=1.0', { type: 'application/json', body: '{"rain":true}' });
  assert.equal(await ask(1), '{"rain":true}');
  const line = JSON.parse(readFileSync(path, 'utf8').trim()) as Record<string, unknown>;
  assert.deepEqual([line['source'], line['host'], line['decision']], ['forecast', 'example.com', 'allow']);
  assert.ok(!JSON.stringify(line).includes('lat'));

  web.set('/v1/north/days?lat=2.0', redirect('https://example.org/'));
  web.set('/v1/north/days?lat=3.0', { body: '<!doctype html><p>Sign in' });
  web.set('/v1/north/days?lat=4.0', { status: 500 });
  await assert.rejects(ask(2), codeIs('policy_blocked'));
  await assert.rejects(ask(3), codeIs('unsupported'));
  await assert.rejects(ask(4), codeIs('tool_failed'));
  await assert.rejects(sources.ask('other', {}, signal), codeIs('not_found'));
  web.net.names.set('example.com', ['10.0.0.1']);
  await assert.rejects(ask(1), codeIs('policy_blocked'));
  assert.equal(web.hits('example.org/'), 0);
});
