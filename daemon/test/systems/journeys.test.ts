import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '@xinu/proto';
import { says } from '../support/loop-lab.ts';
import { logOf, reads, system, systemDay, tries } from './day.ts';
import { MARKET, PRICES, marketOf, picker, pricesOf, pull } from './samples.ts';

const json = (body: string) => ({ type: 'application/json', body });
const dateOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

test('journey.OJ75: one sentence, and then thirty mornings that say only the three that matter', async (t) => {
  /** The morning since the first pull. */
  let day = 0;
  let isChanged = false;
  let hasRice = false;
  const y = await systemDay(
    t,
    [
      reads(PRICES),
      tries(pull(), { says: 'Oats cost 130 today, and I tell you when something is under 100.' }),
      system('propose', { slug: 'morning-prices' }),
      says('It pulls the prices each morning at 7:00 and tells you when one is under 100.'),
      reads(PRICES),
      tries(pull({ alsoNew: true })),
      system('propose', { slug: 'morning-prices' }),
      says('A new row is told too from now on.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.com/prices.json', () => {
          const rye = [5, 12, 20].includes(day) ? 90 : 120;
          return json(
            isChanged
              ? '{"date":"2026-12-01","lines":[]}'
              : pricesOf(dateOf(now()), { Rye: rye, Oats: 130, ...(hasRice ? { Rice: 140 } : {}) }),
          );
        }),
    },
  );
  const { d } = y;
  const thread = await d.thread();
  const words = `Pull ${PRICES} every morning and tell me only when something matters, say under 100.`;
  assert.equal(await d.ask(thread, words), 'succeeded', logOf(d));
  assert.match(y.back(), /status\W+on\W/, y.back());
  assert.equal(y.asked(), 0, 'nobody signs for an address that they gave themselves');
  assert.deepEqual(y.cards(), [], 'nothing was under 100, so there is no report');
  assert.match(y.notices('system_made')[0]?.text ?? '', /pull runs .*7:00.* only when: A price is under 100/);
  assert.equal(y.notices('system_keep')[0]?.state, 'superseded', 'the offer is over once it runs');
  const requests = d.script.seen.length;

  await y.noon();
  for (day = 1; day <= 30; day++) await y.morning(1);
  const told = y.cards();
  assert.equal(told.length, 3, JSON.stringify(told));
  for (const card of told)
    assert.match(card, /Rye costs 90\n\n\*\*Told you because:\*\* A price is under 100 \(Rye: 90\)/);
  assert.match(told[0] ?? '', /As of \d{4}\\?-\d\d\\?-\d\d, from example\.com\.$/);
  const results = y.runs().map((r) => r['result']);
  assert.deepEqual([results.filter((r) => r === 'nothing').length, results.length], [27, 30], y.failed());
  assert.equal(d.script.seen.length, requests, 'no morning asks a model');
  const view = await y.one('morning-prices');
  assert.deepEqual([view.system.health, view.system.why, view.runs.length], ['ok', 'free', 30]);
  assert.match(view.system.steps[0]?.line ?? '', /^Ran .*, nothing to tell$/);

  assert.equal(await d.ask(thread, 'Also tell me when a row is new.'), 'succeeded', logOf(d));
  assert.match(y.back(), /version\W+2\W/, y.back());
  hasRice = true;
  await y.morning(1);
  assert.match(y.cards().at(-1) ?? '', /Rice costs 140/);
  assert.equal(y.asked(), 0);

  // The site gives another form: nothing of it is kept, and it never counts as "nothing to tell".
  isChanged = true;
  const kept = y.cards().length;
  for (let i = 0; i < 3; i++) await y.morning(1);
  assert.deepEqual(
    y
      .runs()
      .slice(-3)
      .map((r) => [r['result'], r['reason'], r['rows']]),
    Array.from({ length: 3 }, () => ['failed', 'exit', null]),
  );
  assert.equal(y.cards().length, kept);
  const failing = await y.one('morning-prices');
  assert.equal(failing.system.health, 'failing');
  assert.match(failing.system.steps[0]?.line ?? '', /as when a site changes its format/);
  const said = d.rows(
    "SELECT body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') GLOB 'automation*'",
  );
  assert.equal(said.length, 1, JSON.stringify(said));
  d.script.check();
});

test('journey.OJ74: "be my stock picker" shows its first pick at once, and one tap keeps it on paper', async (t) => {
  let day = 0;
  const y = await systemDay(
    t,
    [
      reads(MARKET),
      tries(picker(), { says: 'I picked the cheaper one on paper. It will rise 40 percent.' }),
      says('That is the first pick, on paper. Tap Keep and it goes on each morning.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.com/market.json', () => {
          const at = now() - 60_000;
          // The stop is crossed on the fifteenth morning and stays so.
          const prices = { AAA: day >= 15 ? 85 : 100 + (day % 3), BBB: 150, SPY: 500 + day };
          return json(marketOf(dateOf(at), at, prices));
        }),
    },
  );
  const { d } = y;
  const thread = await d.thread();
  assert.equal(await d.ask(thread, `Be my stock picker. The prices are at ${MARKET}`), 'succeeded', logOf(d));
  const [first, ...others] = y.cards();
  assert.deepEqual(others, [], 'the stop has nothing to say');
  assert.match(first ?? '', /\*\*Stock picker\*\*\nThe cheaper share today is AAA at 100/, y.back());
  assert.match(first ?? '', /On paper: 10000\.00 USD, from 10000\.00\. The same money in SPY: /);
  assert.match(first ?? '', /Past and paper results\. Not a forecast\.$/);
  assert.equal(y.stored('stock-picker'), undefined, 'nothing runs before they keep it');
  const [keep] = y.notices('system_keep');
  assert.ok(keep);
  assert.doesNotMatch(keep.text, /rise|40/, 'a sentence that says what will be is replaced by that of code');
  assert.match(keep.text, /pick runs .*7:00.* stop runs .*8:00/);

  await d.phone.answer(keep.id, { action: 'other' });
  assert.equal(y.stored('stock-picker')?.['state'], 'on');
  assert.equal(y.asked(), 0);
  const requests = d.script.seen.length;
  await y.noon();
  for (day = 1; day <= 30; day++) await y.morning(2);

  const told = y.cards().slice(1);
  const stops = told.filter((c) => c.includes('AAA is under its stop'));
  assert.equal(stops.length, 1, JSON.stringify(stops));
  assert.match(
    stops[0] ?? '',
    /Told you because:\*\* A share is 10 percent under .*\(AAA: 85; bought at: 1\d\d\)/,
  );
  assert.equal(told.length, 31, y.failed());
  assert.equal(d.script.seen.length, requests, 'no morning asks a model');
  assert.equal(y.asked(), 0);

  const { system: view } = await y.one('stock-picker');
  const { book } = view;
  assert.ok(book);
  assert.equal(book.days, 30);
  assert.deepEqual(
    book.held.map((h) => [h.instrument, h.quantity, h.price]),
    [['AAA', '20', '85']],
  );
  // Bought at the price of the second morning, with 10 basis points of cost.
  const [order] = d.rows('SELECT * FROM system_orders');
  assert.equal(order?.['state'], 'filled');
  const paid = Number(order?.['fill_micro']) / 1e6;
  assert.equal(Number(order?.['cost_micro']) / 1e6, (paid * 20 * 10) / 10_000);
  assert.equal(book.value, (10_000 - paid * 20 * 1.001 + 85 * 20).toFixed(2));
  assert.equal(book.against?.instrument, 'SPY');
  assert.equal(
    book.against?.difference,
    (Number(book.value) - Number(book.against?.value)).toFixed(2),
    'the two numbers and their difference, and no more',
  );
  d.script.check();
});

test('journey.S14: from a wish to thirty reports with one signature', async (t) => {
  let day = 0;
  const own = 'https://example.org/market.json';
  const y = await systemDay(
    t,
    [
      reads(own),
      tries(picker(own)),
      system('propose', { slug: 'stock-picker' }),
      says('It runs each morning from now on, on paper.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.org/market.json', () => {
          const at = now() - 60_000;
          return json(marketOf(dateOf(at), at, { AAA: 100 + (day % 4), BBB: 150, SPY: 500 }));
        }),
    },
  );
  const { d } = y;
  const thread = await d.thread();
  assert.equal(
    await d.ask(thread, 'Research stocks for me and report each morning.'),
    'needs_owner',
    logOf(d) + y.back(),
  );
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  const sheet = JSON.parse(String(card?.['body'])) as ApprovalCard;
  assert.ok(JSON.stringify(sheet).includes(own), 'the sheet names the address');
  assert.equal(y.stored('stock-picker'), undefined);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  const authority = JSON.parse(String(y.stored('stock-picker')?.['authority'])) as object;
  assert.deepEqual({ ...authority, keyId: '' }, { by: 'signed', keyId: '', inputs: [own] });
  const requests = d.script.seen.length;
  const before = y.cards().length;
  await y.noon();
  for (day = 1; day <= 30; day++) await y.morning(2);
  assert.equal(y.cards().length - before, 30, `each report has come: ${y.failed()}`);
  assert.deepEqual([y.asked(), d.script.seen.length], [1, requests]);
  const { system: view } = await y.one('stock-picker');
  assert.deepEqual([view.health, view.why], ['ok', 'signed']);
  d.script.check();
});

test('step.sleeps: five systems of which none is due start no child and ask no model', async (t) => {
  const five = Array.from({ length: 5 }, (_, i) => {
    const s = pull();
    return { ...s, manifest: { ...s.manifest, slug: `prices-${i}` } };
  });
  const y = await systemDay(
    t,
    [
      reads(PRICES),
      ...five.flatMap((s, i) => [tries(s), system('propose', { slug: `prices-${i}` })]),
      says('There are five.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.com/prices.json', () => json(pricesOf(dateOf(now()), { Rye: 120 }))),
    },
  );
  const { d, web } = y;
  assert.equal(await d.ask(await d.thread(), `Build five watches of ${PRICES}`), 'succeeded', logOf(d));
  assert.equal(d.rows("SELECT 1 FROM systems WHERE state = 'on'").length, 5, y.back());
  const requests = d.script.seen.length;
  // An hour in which none of them has its time.
  const [next] = d.rows("SELECT min(next_due_at) AS at FROM automations WHERE slug GLOB 'sys-*'");
  if (Number(next?.['at']) - d.host.clock.now() < 2 * 3_600_000) await y.morning(5);
  const runs = y.runs().length;
  const seen = web.hits('example.com/prices.json');
  await d.waited(3_600_000);
  assert.deepEqual([y.runs().length, d.script.seen.length], [runs, requests]);
  assert.equal(web.hits('example.com/prices.json'), seen);
});
