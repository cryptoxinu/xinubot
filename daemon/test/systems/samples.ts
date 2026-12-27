import type { Json, JsonObject } from '@xinu/proto';

/** What a bot hands to `system.try`. */
export interface Sample {
  manifest: JsonObject;
  files: Record<string, string>;
}
export const PRICES = 'https://example.com/prices.json';
export const MARKET = 'https://example.com/market.json';
const READS = `import { readFileSync, writeFileSync } from 'node:fs';
const input = JSON.parse(readFileSync('in/input.json', 'utf8'));
const page = (url) => JSON.parse(readFileSync(input.inputs[url], 'utf8'));
const gives = (r) => writeFileSync('out/result.json', JSON.stringify({ v: 1, ...r }));
`;
export const cron = (hour: number): JsonObject => ({ kind: 'cron', expr: `0 ${hour} * * *`, tz: 'owner' });

/** The page of a shop: what each thing costs on this day. */
export const pricesOf = (date: string, prices: Record<string, number>): string =>
  JSON.stringify({ date, rows: Object.entries(prices).map(([name, price]) => ({ name, price })) });

/** "Pull this every morning and tell me only when something matters" (OJ75). */
export function pull({ alsoNew = false } = {}): Sample {
  const tells = alsoNew ? 'A price is under 100, or a row is new' : 'A price is under 100';
  return {
    manifest: {
      ...{ name: 'Morning prices', slug: 'morning-prices' },
      purpose: 'Pulls the prices each morning and says when one is under 100',
      inputs: [PRICES],
      steps: [
        {
          ...{ name: 'pull', run: [['node', 'src/pull.mjs']], trigger: cron(7), delivery: 'push', tells },
          expects: { minRows: 1, maxAgeHours: 72 },
        },
      ],
    },
    files: {
      'src/rules.mjs': `export const under = (rows, limit) => rows.filter((r) => r.price < limit);
export const fresh = (rows, known) => (known === null ? [] : rows.filter((r) => !known.includes(r.name)));
`,
      'src/pull.mjs': `${READS}import { fresh, under } from './rules.mjs';
const { date, rows } = page('${PRICES}');
if (!Array.isArray(rows)) throw new Error('the page has no rows any more');
const known = input.state === null ? null : input.state.known;
const found = [...under(rows, 100)${alsoNew ? ', ...fresh(rows, known)' : ''}];
gives({
  asOf: date,
  rows: rows.map((r) => ({ key: r.name, values: { price: r.price } })),
  state: { known: rows.map((r) => r.name) },
  ...(found.length === 0
    ? { result: 'nothing' }
    : {
        result: 'report',
        text: found.map((r) => r.name + ' costs ' + r.price).join('. '),
        because: found.slice(0, 6).map((r) => ({ field: r.name, value: r.price })),
      }),
});
`,
      'tests/rules.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fresh, under } from '../src/rules.mjs';
test('under', () => assert.deepEqual(under([{ price: 99 }, { price: 100 }], 100), [{ price: 99 }]));
test('fresh', () => assert.deepEqual(fresh([{ name: 'a' }, { name: 'b' }], ['a']), [{ name: 'b' }]));
`,
      'tests/pull.report.json': JSON.stringify({
        ...{ now: Date.UTC(2026, 0, 1), state: null },
        pages: { [PRICES]: pricesOf('2026-01-01', { Rye: 90, Oats: 130 }) },
      }),
      'tests/pull.nothing.json': JSON.stringify({
        ...{ now: Date.UTC(2026, 0, 1), state: { known: ['Rye', 'Oats'] } },
        pages: { [PRICES]: pricesOf('2026-01-01', { Rye: 110, Oats: 130 }) },
      }),
    },
  };
}

export const marketOf = (date: string, at: number, prices: Record<string, number>): string =>
  JSON.stringify({ date, at, prices });
export const BOOK: JsonObject = {
  ...{ currency: 'USD', startCash: 10_000, costBps: 10, perOrder: 2500, perDay: 5000, loss: 2000 },
  ...{ instruments: ['AAA', 'BBB', 'SPY'], against: 'SPY' },
};
/** "Be my stock picker" (OJ74): it buys the cheaper share on paper, shows the book, and says when a stop is crossed. */
export function picker(address = MARKET): Sample {
  return {
    manifest: {
      ...{ name: 'Stock picker', slug: 'stock-picker', inputs: [address], book: BOOK },
      purpose: 'Picks the cheaper of two shares on paper and keeps an eye on it',
      steps: [
        {
          ...{ name: 'pick', run: [['node', 'src/pick.mjs']], trigger: cron(7), delivery: 'inbox' },
          expects: { minMarks: 3, maxAgeHours: 72 },
        },
        {
          ...{ name: 'stop', run: [['node', 'src/stop.mjs']], trigger: cron(8), delivery: 'push' },
          ...{ tells: 'A share is 10 percent under what it was bought for', priority: 'high' },
          expects: { maxAgeHours: 72 },
        },
      ],
    },
    files: {
      'src/rules.mjs': `export const cheaper = (prices) => (prices.AAA <= prices.BBB ? 'AAA' : 'BBB');
export const isUnder = (price, paid) => price < paid * 0.9;
`,
      'src/pick.mjs': `${READS}import { cheaper } from './rules.mjs';
const { date, at, prices } = page('${address}');
const marks = Object.entries(prices).map(([instrument, price]) => ({ instrument, price, at }));
const { held, open, orders } = input.book;
const pick = cheaper(prices);
const fills = open
  .filter((o) => prices[o.instrument] <= o.limit)
  .map((o) => ({ order: o.id, price: prices[o.instrument], at }));
const wants = held.length === 0 && open.length === 0 && !orders.includes('first');
gives({
  result: 'report',
  asOf: date,
  text: 'The cheaper share today is ' + pick + ' at ' + prices[pick],
  marks,
  fills,
  orders: wants
    ? [{ id: 'first', instrument: pick, side: 'buy', quantity: '20', limit: prices[pick] + 5, currency: 'USD' }]
    : [],
  state: { paid: fills.length > 0 ? fills[0].price : (input.state?.paid ?? null) },
});
`,
      'src/stop.mjs': `${READS}import { isUnder } from './rules.mjs';
const { date, prices } = page('${address}');
const paid = input.steps.pick?.paid ?? null;
const isCrossed = paid !== null && isUnder(prices.AAA, paid);
const isNew = isCrossed && input.state?.told !== true;
gives({
  asOf: date,
  state: { told: isCrossed },
  ...(isNew
    ? {
        result: 'report',
        text: 'AAA is under its stop',
        because: [{ field: 'AAA', value: prices.AAA }, { field: 'bought at', value: paid }],
      }
    : { result: 'nothing' }),
});
`,
      'tests/rules.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cheaper, isUnder } from '../src/rules.mjs';
test('cheaper', () => assert.equal(cheaper({ AAA: 1, BBB: 2 }), 'AAA'));
test('under', () => assert.deepEqual([isUnder(89, 100), isUnder(90, 100)], [true, false]));
`,
      'tests/stop.report.json': JSON.stringify({
        ...{ now: Date.UTC(2026, 0, 2), steps: { pick: { paid: 100 } } },
        pages: { [address]: marketOf('2026-01-01', Date.UTC(2026, 0, 1), { AAA: 80, BBB: 200, SPY: 500 }) },
      }),
      'tests/stop.nothing.json': JSON.stringify({
        ...{ now: Date.UTC(2026, 0, 2), steps: { pick: { paid: 100 } } },
        pages: { [address]: marketOf('2026-01-01', Date.UTC(2026, 0, 1), { AAA: 99, BBB: 200, SPY: 500 }) },
      }),
    },
  };
}

/** One step without any page, started by hand. `body` is what it does with `input`, `page` and `gives`. */
export const byHand = (body: string, more: JsonObject = {}, step: JsonObject = {}): Sample => ({
  manifest: {
    ...{ name: 'Counter', slug: 'counter', purpose: 'Counts how often it was started' },
    steps: [
      {
        ...{ name: 'count', run: [['node', 'src/count.mjs']], trigger: { kind: 'manual' } },
        ...{ delivery: 'inbox', ...step },
      },
    ],
    ...more,
  },
  files: {
    'src/count.mjs': `${READS}${body}\n`,
    'tests/one.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
test('one', () => assert.equal(1, 1));
`,
  },
});
export const COUNTS =
  "const n = (input.state?.n ?? 0) + 1;\ngives({ result: 'report', text: 'Started ' + n + ' times', rows: [{ key: 'n', values: { n } }], state: { n } });";

export const asArgs = ({ manifest, files }: Sample, more: JsonObject = {}): JsonObject => ({
  ...{ manifest: manifest as Json, files: files as Json, ...more },
});
