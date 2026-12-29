import type { JsonObject } from '@xinu/proto';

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
export const pricesOf = (date: string, prices: Record<string, number | string>): string =>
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

/** The stock picker with a page of its own. */
export function pickerPage(): Sample {
  const s = picker();
  const draws = `writeFileSync('out/pages/book.json', JSON.stringify({
  title: 'Picks', blocks: [{ type: 'stat', id: 'pick', label: 'Cheaper today', value: pick }],
}));
gives({`;
  return {
    manifest: { ...s.manifest, pages: [{ name: 'book', title: 'Picks', step: 'pick' }] },
    files: { ...s.files, 'src/pick.mjs': (s.files['src/pick.mjs'] ?? '').replace('gives({', draws) },
  };
}

export const FIVE = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'];
/** "Five shares for ten years, on paper" (OJ40): bought once, and a page that begins with why it is these. */
export function fiveShares(): Sample {
  return {
    manifest: {
      ...{ name: 'Five shares', slug: 'five-shares', inputs: [MARKET] },
      purpose: 'Holds five shares on paper for ten years and shows what they are worth',
      book: { ...BOOK, perOrder: 1000, instruments: [...FIVE, 'SPY'] },
      pages: [{ name: 'five', title: 'Five for ten years', step: 'look' }],
      steps: [
        {
          ...{ name: 'look', run: [['node', 'src/look.mjs']], trigger: cron(7), delivery: 'none' },
          expects: { minMarks: 6, maxAgeHours: 72 },
        },
      ],
    },
    files: {
      'src/rules.mjs': `export const shares = (money, price) => String(Math.floor(money / price));
`,
      'src/look.mjs': `${READS}import { shares } from './rules.mjs';
const five = ${JSON.stringify(FIVE)};
const { date, at, prices } = page('${MARKET}');
const marks = Object.entries(prices).map(([instrument, price]) => ({ instrument, price, at }));
const { open, orders } = input.book;
writeFileSync('out/pages/five.json', JSON.stringify({
  title: 'Five for ten years',
  blocks: [
    { type: 'text', id: 'why', text: 'Why these: five trades that have little to do with each other, in equal parts.' },
    { type: 'list', id: 'five', title: 'Today', unit: 'USD', rows: five.map((x) => ({ id: x, title: x, end: prices[x] })) },
  ],
}));
gives({
  result: 'report',
  asOf: date,
  text: 'Five shares in equal parts, on paper',
  marks,
  fills: open.map((o) => ({ order: o.id, price: prices[o.instrument], at })),
  orders: orders.length > 0 ? [] : five.map((x) => (
    { id: 'buy-' + x, instrument: x, side: 'buy', quantity: shares(900, prices[x]), limit: prices[x] + 5, currency: 'USD' }
  )),
  state: null,
});
`,
      'tests/rules.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shares } from '../src/rules.mjs';
test('shares', () => assert.equal(shares(900, 101), '8'));
`,
    },
  };
}

/** The state of the log as each of its steps draws it. An older version kept no note. */
const LOG_VIEW = (withNote: boolean): string => `
const runs = all.map((r) => ({ id: 'r' + r.n, title: r.day, end: r.km${withNote ? ', ...(r.note ? { detail: r.note } : {})' : ''} }));
const view = {
  title: 'Runs',
  blocks: [
    { type: 'stat', id: 'total', label: 'All runs', value: { rule: 'sum', of: { block: 'runs', field: 'end' } }, unit: 'km' },
    { type: 'section', id: 'new', title: 'Add a run', blocks: ['km'${withNote ? ", 'note'" : ''}, 'send'] },
    { type: 'stepper', id: 'km', label: 'Distance', min: 1, max: 60, value: 5, unit: 'km' },${
      withNote ? "\n    { type: 'field', id: 'note', label: 'How it felt', lines: 'one' }," : ''
    }
    { type: 'button', id: 'send', action: 'add' },
    { type: 'list', id: 'runs', title: 'Runs', rows: runs.reverse(), unit: 'km' },
  ],
  actions: [{ id: 'add', label: 'Add', role: 'main', does: { step: 'log' } }],
};
writeFileSync('out/pages/log.json', JSON.stringify(view));`;
/** "Log my runs" (OJ24): a page with a form, a chart, and a step that adds up each week. No step has an address. */
export function runLog({ withNote = false } = {}): Sample {
  return {
    manifest: {
      ...{ name: 'Running log', slug: 'running-log', purpose: 'Keeps every run and adds them up each week' },
      pages: [
        { name: 'log', title: 'Runs', step: 'log' },
        { name: 'weeks', title: 'Weeks', step: 'week' },
      ],
      steps: [
        {
          ...{ name: 'log', run: [['node', 'src/log.mjs']], delivery: 'none' },
          trigger: { kind: 'form', page: 'log', form: 'add' },
        },
        {
          ...{ name: 'week', run: [['node', 'src/week.mjs']], delivery: 'inbox' },
          trigger: { kind: 'cron', expr: '0 8 * * 1', tz: 'owner' },
        },
      ],
    },
    files: {
      'src/rules.mjs': `export const dayOf = (at) => new Date(at).toISOString().slice(0, 10);
/** The Monday of its week. */
export const weekOf = (day) => {
  const at = Date.parse(day);
  return dayOf(at - ((new Date(at).getUTCDay() + 6) % 7) * 86_400_000);
};
export const sums = (runs) => {
  const by = new Map();
  for (const r of runs) by.set(weekOf(r.day), (by.get(weekOf(r.day)) ?? 0) + r.km);
  return [...by].map(([week, km]) => ({ week, km }));
};
`,
      'src/log.mjs': `${READS}import { dayOf } from './rules.mjs';
const was = input.state?.runs ?? [];
const km = input.form?.values.km;
if (input.form && !(Number.isInteger(km) && km > 0)) throw new Error('no distance');
const all = input.form
  ? [...was, { n: was.length + 1, day: dayOf(input.form.at), km${withNote ? ", note: String(input.form.values.note ?? '')" : ''} }]
  : was;
${LOG_VIEW(withNote)}
gives({ result: 'nothing', rows: all.map((r) => ({ key: 'r' + r.n, values: { day: r.day, km: r.km } })), state: { runs: all } });
`,
      'src/week.mjs': `${READS}import { sums } from './rules.mjs';
const weeks = sums(input.steps.log?.runs ?? []);
const view = {
  title: 'Weeks',
  blocks: weeks.length === 0
    ? [{ type: 'text', id: 'none', text: 'No runs yet.' }]
    : [{ type: 'chart', id: 'weeks', title: 'Each week', kind: 'bars', x: weeks.map((w) => w.week), series: [{ name: 'Distance', values: weeks.map((w) => w.km), unit: 'km' }] }],
};
writeFileSync('out/pages/weeks.json', JSON.stringify(view));
gives(weeks.length === 0
  ? { result: 'nothing' }
  : { result: 'report', text: 'So far ' + weeks.reduce((sum, w) => sum + w.km, 0) + ' km in ' + weeks.length + ' weeks' });
`,
      'tests/rules.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sums, weekOf } from '../src/rules.mjs';
test('week', () => assert.deepEqual(['2026-01-05', '2026-01-11'].map(weekOf), ['2026-01-05', '2026-01-05']));
test('sums', () => assert.deepEqual(sums([{ day: '2026-01-05', km: 3 }, { day: '2026-01-06', km: 4 }]), [{ week: '2026-01-05', km: 7 }]));
`,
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
  ...{ manifest, files, ...more },
});
