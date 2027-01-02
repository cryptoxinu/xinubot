import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import shipped from '../../data/ages.json' with { type: 'json' };
import { DateList, raiseNotices } from '../../src/helper/dates.ts';
import { type Known, agesOf, known } from '../../src/update/ages.ts';
import { updating } from '../support/updating.ts';

const DAY = 24 * 60 * 60_000;
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

test('ages.rows: each thing that ends is said once, 14 days ahead, and stands on the page before that', async (t) => {
  const k: Known = {
    ages: { node: { major: 26, ends: '' }, models: [] },
    proofEnds: 0,
    listsRead: 0,
    builtAt: 0,
  };
  const u = await updating(t, [{ events: [{ text: 'Here I am.' }, { stop: 'end' }] }], { ages: () => k });
  const { d } = u;
  await d.ask(await d.thread(), 'Are you there?');
  const model = String(d.rows('SELECT model FROM usage')[0]?.['model']);
  const from = d.host.clock.now();
  Object.assign(k.ages.node, { ends: dayOf(from + 70 * DAY) });
  k.ages.models.push({ maker: 'One', ends: [{ on: dayOf(from + 30 * DAY), ids: ['never-asked', model] }] });
  Object.assign(k, { proofEnds: from + 50 * DAY, listsRead: from - 60 * DAY, builtAt: from - 100 * DAY });

  let now = from;
  const dates = new DateList(d.host.log);
  dates.register('ages', () => d.store.readTx((r) => agesOf(r, now, k)));
  /** By their ids: the same words said twice are two notices. */
  const noticed = (): { id: string; text: string }[] =>
    d
      .rows(
        "SELECT id, json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = 'date_near'",
      )
      .map((r) => ({ id: String(r['id']), text: String(r['text']) }));
  const old = new Set(noticed().map(({ id }) => id));
  const said: [number, string][] = [];
  for (let day = 0; day <= 60; day += 1) {
    now = from + day * DAY;
    raiseNotices({ store: d.store, dates, now });
    for (const { id, text } of noticed().filter((one) => !old.has(one.id))) {
      old.add(id);
      said.push([day, text]);
    }
  }
  const month = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const begins = [
    `The model ${model}: the date is in 14 days.`,
    `Nobody has looked after Xinu Bot since ${month.format(from - 100 * DAY)}. It still works`,
    'What proves where an update comes from: the date is in 14 days.',
    'Node, on which Xinu Bot runs: the date is in 14 days.',
  ];
  assert.deepEqual(
    said.map(([day, text], i) => [day, text.slice(0, begins[i]?.length)]),
    [16, 20, 36, 56].map((day, i) => [day, begins[i]]),
    'the age of the prices is no notice, and nothing comes twice',
  );

  const onThePage = async () => (await u.status()).upkeep?.map((r) => r.kind);
  assert.deepEqual(await onThePage(), ['model_end', 'update_proof']);
  Object.assign(k, { listsRead: from - 91 * DAY, builtAt: from - 122 * DAY });
  assert.deepEqual(await onThePage(), ['care', 'price_list', 'model_end', 'update_proof']);
  // A build of somebody who is at work on it has no age, and what is far away is no line of the page.
  Object.assign(k, { listsRead: from, builtAt: null, proofEnds: from + 61 * DAY });
  k.ages.models.length = 0;
  assert.equal(await onThePage(), undefined);
});

test('ages.read: each date that we keep by hand has its maker, its page and the day on which it was read', () => {
  const isDay = (day: string): boolean => !Number.isNaN(Date.parse(day)) && dayOf(Date.parse(day)) === day;
  for (const one of [shipped.node, ...shipped.models]) {
    assert.ok(isDay(one.read), one.source);
    assert.equal(new URL(one.source).protocol, 'https:');
  }
  assert.ok(isDay(shipped.node.ends));
  const node = readFileSync(join(import.meta.dirname, '../../../.node-version'), 'utf8');
  assert.equal(shipped.node.major, Number(node.split('.')[0]), 'another Node has another end');
  const ends = shipped.models.flatMap((m) => m.ends);
  assert.ok(ends.every(({ on }) => isDay(on)));
  const ids = ends.flatMap((e) => e.ids);
  assert.deepEqual(ids, [...new Set(ids)]);
});

test('ages.read: the end of the proof is read out of the roots that we ship', () => {
  const k = known();
  assert.ok(k.proofEnds > Date.parse('2030-01-01') && k.proofEnds < Date.parse('2040-01-01'));
  assert.ok(k.listsRead > Date.parse('2026-01-01'));
  assert.equal(k.builtAt, null, 'this is no build');
});
