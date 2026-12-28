import { writeFileSync } from 'node:fs';
import type { Json, JsonObject, LocalOp, View } from '@xinu/proto';
import { cardBlocks, cutRows, sayUnshown, standing } from '../../src/views/cut.ts';
import { derive, sayLack, sayMissing, sayValue } from '../../src/views/derive.ts';
import {
  answered,
  chosen,
  firstOf,
  held,
  quizOf,
  sayAge,
  shuffled,
  sorted,
  tapped,
  thinned,
  tintOf,
  wordOf,
} from '../../src/views/local.ts';
import { amountOf, clockOf, momentOf, sayAmount, saySpan } from '../../src/views/numbers.ts';
import { placesIn } from '../../src/views/order.ts';
import { type State, stateOf } from '../../src/views/rows.ts';
import { TWELVE_TIMES, allBefore, bareView, fixture, fixtures, pathOf, viewOf } from './support.ts';

/**
 * The cases that both languages must agree on. The inputs are written here by hand, the answers are what this code
 * gives, and `derive.test.ts` and `local.test.ts` hold the code to answers written by hand.
 * `node daemon/test/views/vectors.ts` writes the file anew; `Rules` of XinuKit reads it.
 */
export const FILE = 'proto/vectors/views-v1.json';

const json = (v: unknown): Json => JSON.parse(JSON.stringify(v)) as Json;

const AMOUNTS = [
  ...[
    '1,284.30 EUR',
    '1.284,30 €',
    '−6.2%',
    '-3',
    '+11.2%',
    '$12',
    '12',
    '0.5 h',
    '4 of 10',
    '1 200 EUR',
    '12,5 kg',
  ],
  ...['', 'LW 482', '10:30', '2027-03-11', '42,000 pts + 96', 'none', '1,2,3', '•• 42'],
  // Thousands by a dot: right for money and where there are two of them, else only the writer knows.
  ...[
    '1.450 EUR',
    '€1.450',
    '1.450 euros',
    '1.200,00 EUR',
    '2.350.000 EUR',
    '2.350.000',
    '1.450 km',
    '1.450',
  ],
  ...['1.459 EUR/l', '0.450 kg', '0,450 kg', '3.125%', '612,50 €', '12.345.6', '−1.450 EUR'],
  // What the patterns allow at their edges, for a reader that has none.
  ...[
    '1,284 300',
    '1 234.567',
    '0.450',
    '012',
    '1,2345',
    '1.2.3',
    '1,234.',
    '€ 12',
    '€ - 12 EUR',
    '12  EUR',
    '12 EUR 3',
  ],
  ...[
    '12;',
    '12 %',
    '3.5\u00a0km',
    '1\u202f200,5',
    '1234.567 km',
    '12 aaaaaaaaaaaaaaaaaaaa',
    '12 aaaaaaaaaaaaaaaaaaaaa',
  ],
  // The common ways to write money, and what a mark of a source leaves of a text.
  ...[
    'EUR 300',
    'EUR300',
    'US$300',
    '300 US$',
    '300,- €',
    '1.200,-- EUR',
    '300.– CHF',
    'ca. 300 EUR',
    'ca.300',
  ],
  ...[
    'about 300 EUR',
    'aboutt 300',
    '~ 300 EUR',
    "1'200.50 CHF",
    '1’200',
    '1 200,50 EUR',
    '1 200.5',
    '1\u2009200',
  ],
  ...[
    '300 Eur',
    '300 eur',
    '3 try',
    'TRY 3',
    '300 EUR*',
    '4 †',
    '−€12',
    '- € - 12',
    '+$ 5',
    'EUR -5',
    'EURO 5',
  ],
  ...['300 EUR (shop.example)', '300 EUR [s1]', '300 [s1, s22] (a.example, source not found)', '300 (2.50)'],
  ...['300 (a b.example)', '300 ()', '[s1]', '2 x 30 EUR', '1,234,56', 'R$ 5', '5 kr.', 'A$7'],
  ...['1000000000000000', '1000000000000001 EUR', '9.000.000.000.000.000 EUR', '٣', '1e19', ' 7 km '],
];
const MOMENTS = [
  ...[
    '2027-03-11',
    '2027-03-11T09:41',
    '2027-03-11 9:41',
    '2027-03-11T09:41:12Z',
    '2027-03-11T09:41+01:00',
    '5:40',
  ],
  ...['2027-02-30', '25:00', '10:75', 'noon', '11 March', '2024-02-29'],
];
const SAYS: [number, string, number?][] = [
  ...([
    [10412.6, 'EUR'],
    [1500, 'EUR'],
    [-6.2, '%'],
    [0, ''],
    [-0.001, ''],
    [0.004, 'EUR'],
    [0.00419, ''],
    [5.5e-17, ''],
    [-3.2e-10, 'EUR'],
    [4.21e-13, ''],
    [1234567.891, ''],
    [26, '°'],
  ] as [number, string][]),
  ...([
    [2.1, '×'],
    [-12, '€'],
    [0.5, 'h'],
    [1200, 'years'],
    [99.999, 'EUR'],
    [5, 'km', 1],
    [-0.02, '%', 0],
    [0.0004, 'km', 1],
    [0.06, 'km', 1],
    [0, 'EUR', 2],
  ] as [number, string, number?][]),
];

const LABELS: string[][] = [
  ...[
    'Dec Nov Oct',
    'Dec Jan',
    'Jan Dec',
    'Dec Nov',
    'Oct Jan',
    'Jan Jun',
    'Jun Jan',
    'Nov Dec Jan Feb',
    'Sep Nov Jan Mar',
    'Jan Nov Mar',
    'Jän März Mai Okt',
    'Mar Apr May Jun Jul Aug Sep Oct Nov Dec Jan Feb Mar',
    '2025 2024 2023',
    '2025 2025 2024',
    '2025/26 2024/25',
    '2026/12 2026/11',
    'Fri Sat Sun Mon',
    'Mi Di Mo',
    'so sa',
    'Q3 Q4 Q1',
    'Q4 Q3',
    'M T W T F S S',
    'J F M A M J J A S O N D',
    '22:00 23:00 0:00',
    '3 2 1',
    '3 1 2',
    '0.5 1 1.5',
    'T-3 T-2',
    '3/11 4/11',
    '11/3 11/4',
    '13/3 1/4',
    'Dec Dec',
    'Dec',
    'Jan Dec Feb',
    'Jan Feb May',
    'Mar Jan',
    'Aug Jan',
    'Jan Jul',
    'Jan Jul Jan',
    'Jan May Sep Jan',
    'Q1 Q3',
    'Q3 Q1',
    'Q1 Q4',
    'Q1 Q4 Q3',
    'Mon Sun',
    'Mon Wed Fri Sun',
    'Mon Tue Wed Thu Fri Sat Sun Mon Tue',
    '5 4 3 2',
  ].map((l) => l.split(' ')),
  ...[
    'Jan 2027|Dec 2026',
    '2026 Dec|2027 Jan',
    "Dec '26|Jan '27|Feb '27",
    "Jan '26|Dec '25",
    '1 Mar|8 Mar|15 March',
    'March 1st|March 2nd',
    '11. März 2027|4. März 2027',
    '3. Mai 26|1. Mai 26',
    'Mon 8 Mar|Tue 9 Mar',
    '24.12.|31.12.|07.01.',
    '11.03.2027|12.02.2027',
    'KW 51|KW 52|KW 1',
    'KW 53|KW 1',
    'Week 3|Week 2|Week 1',
    'KW 1 2027|KW 52 2026',
    'Q1 2027|Q4 2026',
    '2026 Q4|2027 Q1',
    'Run 1|Run 2|Run 10',
    '5 km|10 km',
    '5 km|10 m',
    '2024|2025|2026 (so far)',
    '2025|2026 so far',
    '9 am|12 pm|3 pm',
    '8 Uhr|9 Uhr',
    '3 days ago|2 days ago',
    'Start|Now',
    'Dec|later',
    'Dec|2026',
    '|Dec',
    '2027-03-11|2027-03-10T09:00',
    '32 Mar|1 Apr',
    'Q5|Q1',
    '30 days|20 days|10 days',
    '4 weeks|3 weeks|2 weeks',
    'Oct ’25|Jan ’26',
    "Dec'26|Jan'27",
    '24 Dec 18|25 Dec 10',
    '3/11/2027|4/11/2027',
    '3/11/2027|11/3/2027',
    '11 3 2027|11 2 2027',
    'KW 53 2026|KW 1 2027',
    // A year has no week 0 and none after 53, and a number may be longer than one that a computer counts with.
    'KW 0 2026|KW 1 2026',
    'KW 54 2026|KW 1 2027',
    'KW 9223372036854775807 2026|KW 3 2026',
    'KW 99999999999999999999999 2026|KW 3 2026',
    '9223372036854775807/3/2026|1/3/2026',
    '2010/11|2011/12',
    '2024/06|2024/05',
  ].map((l) => l.split('|')),
];

const rows = (...list: object[]): object => ({
  type: 'list',
  id: 'rows',
  rows: list.map((r, i) => ({ id: `r${i}`, title: `Row ${i}`, ...r })),
});
const stat = (rule: string, more: object = {}, field?: string): object => ({
  type: 'stat',
  id: `${rule}${Object.keys(more).length}`,
  value: { rule, of: { block: 'rows', ...(field === undefined ? {} : { field }) }, ...more },
});
const every = (field: string): object[] =>
  ['count', 'sum', 'share', 'mean', 'min', 'max', 'last', 'change'].map((r) => stat(r, {}, field));

const undated = (field: string): object[] => ['min', 'last', 'change'].map((r) => stat(r, {}, field));
const months = (...names: string[]): object =>
  rows(...names.map((month, i) => ({ cells: { month, n: [300, 200, 100][i] ?? 0 } })));

/** Each side of `left`, `per` and `until`, and what is no side. */
const TWO = viewOf([
  { type: 'stat', id: 'goal', value: 4000, unit: 'EUR' },
  { type: 'slider', id: 'extra', label: 'A month', min: 0, max: 500, value: 200, unit: 'EUR a month' },
  { type: 'stepper', id: 'people', label: 'People', value: 4 },
  { type: 'picker', id: 'when', label: 'When', kind: 'date', value: '2027-04-01' },
  ...Object.entries({
    open: { rule: 'left', a: 'goal', b: { rule: 'sum', of: { block: 'saved' } } },
    months: { rule: 'per', a: 'open', b: 'extra' },
    night: { rule: 'per', a: 'hotel.r1.price', b: { rule: 'nights', of: { block: 'hotel' } } },
    head: { rule: 'per', a: 'goal', b: 'people' },
    ratio: { rule: 'per', a: '3.000 EUR', b: 'goal' },
    named: { rule: 'per', a: 'goal', b: 'people', unit: 'EUR for each of you' },
    trip: { rule: 'until', a: 'hotel.r1.at' },
    first: { rule: 'until', a: { rule: 'min', of: { block: 'saved', field: 'at' } }, unit: 'days to go' },
    chosen: { rule: 'until', a: 'when', unit: 'days to go' },
    unknown: { rule: 'left', a: 'table.b.cost', b: 3 },
    by_title: { rule: 'left', a: 'table.Bakery.cost', b: '−2.50 EUR' },
    no_side: { rule: 'left', a: 'budget', b: 3 },
    no_b: { rule: 'per', a: 3 },
    no_field: { rule: 'left', a: 'table.a.price', b: 3 },
    no_number: { rule: 'left', a: 3, b: 'table.a.shop' },
    no_date: { rule: 'until', a: 'table.a.shop' },
    other: { rule: 'left', a: 'goal', b: '3 km' },
    deep: { rule: 'left', a: { rule: 'per', of: { block: 'saved' } }, b: 3 },
    after: { rule: 'left', a: 'gone', b: 3, result: 7 },
  }).map(([id, value]) => ({ type: 'stat', id, value })),
  { type: 'left_out', id: 'gone', was: 'map', why: 'not_yet', text: 'The way can’t be shown here yet.' },
  {
    ...{ type: 'list', id: 'saved', unit: 'EUR' },
    rows: [
      { title: 'January', end: 1500, at: '2027-01-31' },
      { title: 'April', end: 500, at: '2027-04-30' },
    ],
  },
  {
    ...{ type: 'list', id: 'hotel' },
    rows: [{ id: 'r1', title: 'Hotel', at: '2027-03-23', until: '2027-03-26', cells: { price: '360 EUR' } }],
  },
  {
    ...{ type: 'table', id: 'table', total: ['cost', 'part'], where: { field: 'cost', atLeast: 100 } },
    columns: [
      { key: 'shop', title: 'Shop' },
      { key: 'cost', title: 'Cost', unit: 'EUR' },
      { key: 'part', title: 'Part', kind: 'percent' },
    ],
    rows: [
      { id: 'a', cells: { shop: 'Bakery', cost: 11.4, part: 20 }, readAt: '2027-03-10' },
      { id: 'b', cells: { shop: 'Market', part: 30 } },
      { id: 'c', cells: { shop: 'Florist', cost: 300, part: 50 } },
    ],
  },
]);

/** What is not known of a row: each sum says it, and no rule that ranks prefers the row for it. */
const PARTS = viewOf([
  ...every('total').map((s) => {
    const { value, ...rest } = s as { value: { of: object } };
    return { ...rest, value: { ...value, of: { ...value.of, block: 't' } } };
  }),
  { type: 'stat', id: 'best', value: { rule: 'min', of: { block: 't', field: 'total' }, show: 'name' } },
  {
    ...{ type: 'stat', id: 'below' },
    value: { rule: 'count', of: { block: 't' }, where: { field: 'total', atMost: 40 } },
  },
  { type: 'stat', id: 'left', value: { rule: 'left', a: 100, b: 't.a.total' } },
  { type: 'stat', id: 'whole', value: { rule: 'left', a: 100, b: 't.c.total' } },
  {
    ...{ type: 'table', id: 't', total: ['fees', 'total'] },
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'at', title: 'Day', kind: 'date' },
      { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
      { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
      { key: 'tax', title: 'VAT, EUR', kind: 'money', unit: 'EUR' },
      { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'extra'] },
      { key: 'extra', title: 'Extra', kind: 'sum', unit: 'EUR', of: ['fees', 'tax'] },
      { key: 'part', title: 'Part', kind: 'share', of: ['total'] },
      { key: 'cost', title: 'Cost', kind: 'share', of: ['price'] },
      { key: 'fit', title: 'Fit', kind: 'score', parts: [{ field: 'total', good: 'low' }] },
    ],
    rows: [
      { id: 'a', cells: { name: 'a', at: '2027-03-01', price: 10, tax: 2 } },
      { id: 'b', cells: { name: 'b', at: '2027-03-02', price: 40, fees: 5, tax: 1 } },
      { id: 'c', cells: { name: 'c', at: '2027-03-03', price: 30, fees: 0, tax: 0 } },
      { id: 'd', cells: { name: 'd', at: '2027-03-04', price: 5 } },
      { id: 'e', cells: { name: 'e', at: '2027-03-05', price: 20, fees: '', tax: 'open' } },
      { id: 'f', isTotal: true, cells: { name: 'Total', price: 105 } },
    ],
  },
  { type: 'chart', id: 'bars', kind: 'bars', rows: 't', by: 'name', series: [{ name: 'T', field: 'total' }] },
  {
    ...{ type: 'calendar', id: 'week', kind: 'week', from: '2027-03-01', to: '2027-03-07' },
    ...{ rows: 't', field: 'total' },
  },
]);

const OFFER = [
  { key: 'name', title: 'Name' },
  { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
  { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
  { key: 'tax', title: 'VAT, EUR', kind: 'money', unit: 'EUR' },
  { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees', 'tax'] },
];
/** A word is said as it stands: beside what is not known, as yes or no, and cut where it is long. */
const words = (more: object, columns: object[] = []): View =>
  viewOf([
    ...['fees', 'tax', 'total'].map((field) => ({
      ...{ type: 'stat', id: field },
      value: { rule: 'sum', of: { block: 't', field } },
    })),
    { type: 'stat', id: 'left', value: { rule: 'left', a: 100, b: 't.a.total' } },
    { type: 'stat', id: 'of_fees', value: { rule: 'left', a: 100, b: 'fees' } },
    {
      ...{ type: 'table', id: 't', total: ['fees', 'tax', 'total'], ...more },
      columns: [...OFFER, ...columns],
      rows: [
        { id: 'a', cells: { name: 'a', price: 10, fees: 'included', tax: 2 } },
        { id: 'b', cells: { name: 'b', price: 40, fees: 5, tax: 1 } },
        { id: 'c', cells: { name: 'c', price: 30, fees: 'included' } },
        { id: 'd', cells: { name: 'd', price: 20, fees: true, tax: false } },
        { id: 'e', cells: { name: 'e', price: 20, fees: ` ${'é😀'.repeat(30)}`, tax: 0 } },
        { id: 'f', cells: { name: 'f', price: 25, tax: 3 } },
      ],
    },
  ]);
const TWICE = viewOf([
  {
    ...{ type: 'table', id: 't', total: ['total', 'all'] },
    columns: [
      ...OFFER.slice(0, 4),
      { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees', 'price'] },
      { key: 'all', title: 'All', kind: 'sum', unit: 'EUR', of: ['total', 'tax', 'total', 'tax'] },
    ],
    rows: [
      { cells: { name: 'a', price: 10, fees: 5, tax: 1 } },
      { cells: { name: 'b', price: 40, tax: 1 } },
      { cells: { name: 'c', price: 40 } },
    ],
  },
]);
/** Rules whose filter meets an empty cell, a sum that is not whole, a word and a day that nobody knows. */
const OPEN = viewOf([
  ...[
    { field: 'fees', atLeast: 1 },
    { field: 'total', atMost: 40 },
    { field: 'tax', atLeast: 0, atMost: 2 },
    { field: 'at', atLeast: '2027-03-02' },
    { field: 'total', atMost: 40, control: 'pick' },
    { field: 'fees', set: true },
  ].flatMap((where, i) => [
    { type: 'stat', id: `count_${i}`, value: { rule: 'count', of: { block: 't' }, where } },
    ...['sum', 'mean', 'share', 'max'].flatMap((rule) =>
      ['price', 'total'].map((field) => ({
        ...{ type: 'stat', id: `${rule}_${field}_${i}` },
        value: { rule, of: { block: 't', field }, where },
      })),
    ),
    {
      ...{ type: 'stat', id: `left_${i}` },
      value: { rule: 'left', a: 500, b: { rule: 'sum', of: { block: 't', field: 'price' }, where } },
    },
  ]),
  { type: 'field', id: 'pick', label: 'Total', value: '45' },
  {
    ...{ type: 'table', id: 't' },
    columns: [...OFFER, { key: 'at', title: 'Day', kind: 'date' }],
    rows: [
      { id: 'a', cells: { name: 'a', price: 10, tax: 2, at: '2027-03-01' } },
      { id: 'b', cells: { name: 'b', price: 40, fees: 5, tax: 0, at: '2027-03-02' } },
      { id: 'c', cells: { name: 'c', price: 30, fees: 0, tax: 0 } },
      { id: 'd', cells: { name: 'd', price: 20, fees: 1, tax: 'open', at: 'soon' } },
      { id: 'e', cells: { name: 'e', fees: 1, tax: 1, at: '2027-03-04' } },
      { id: 'f', isTotal: true, cells: { name: 'Total', price: 100 } },
    ],
  },
]);
/** A table that shows only some of its rows, by a sum that is not whole in each. */
const SHOWN = viewOf([
  { type: 'stat', id: 'sum', value: { rule: 'sum', of: { block: 't', field: 'price' } } },
  { type: 'stat', id: 'left', value: { rule: 'left', a: 't.a.total', b: 1 } },
  {
    ...{ type: 'table', id: 't', total: ['price', 'total'], where: { field: 'total', atMost: 60 } },
    columns: OFFER,
    rows: [
      { id: 'a', cells: { name: 'a', price: 10, tax: 2 } },
      { id: 'b', cells: { name: 'b', price: 40, fees: 5, tax: 1 } },
      { id: 'c', cells: { name: 'c', price: 90, fees: 5, tax: 1 } },
      { id: 'd', cells: { name: 'd', price: 30, fees: 'included', tax: 0 } },
    ],
  },
]);
/** What is left of a budget, and what each costs: a total row is none of the rows. */
const BESIDE_TOTALS = viewOf([
  ...['bill', 'costs'].flatMap((block) => [
    {
      ...{ type: 'stat', id: `left_${block}` },
      value: { rule: 'left', a: '15000 EUR', b: { rule: 'sum', of: { block, field: 'end' } } },
    },
    {
      ...{ type: 'stat', id: `per_${block}` },
      value: {
        ...{ rule: 'per', a: { rule: 'sum', of: { block, field: 'end' } } },
        b: { rule: 'count', of: { block } },
      },
    },
  ]),
  {
    ...{ type: 'list', id: 'bill', unit: 'EUR' },
    rows: [
      { title: 'Hotel', end: 900 },
      { title: 'Ferry', end: 100 },
      { title: 'Subtotal', end: 1000, isTotal: true },
      { title: 'Taxi', end: 50 },
      { title: 'Total', end: 1050, isTotal: true },
    ],
  },
  {
    ...{ type: 'table', id: 'costs' },
    columns: [
      { key: 'what', title: 'What' },
      { key: 'end', title: 'Cost', kind: 'money', unit: 'EUR' },
    ],
    rows: [
      { cells: { what: 'Hotel', end: 900 } },
      { cells: { what: 'Ferry', end: 100 } },
      { isTotal: true, cells: { what: 'Total', end: 1000 } },
    ],
  },
]);

/** Filters that leave out what they cannot judge: an empty cell, a word, a day, and a row that something else keeps out. */
const UNSHOWN = viewOf([
  {
    ...{ type: 'table', id: 'table', where: { field: 'total', atMost: 60 }, total: ['price'] },
    columns: OFFER,
    rows: [
      { cells: { name: 'a', price: 10, tax: 2 } },
      { cells: { name: 'b', price: 40, fees: 5, tax: 1 } },
      { cells: { name: 'c', price: 90, fees: 5, tax: 1 } },
      { cells: { name: 'd', price: 20, fees: 9 } },
      { isTotal: true, cells: { name: 'Total', price: 160 } },
    ],
  },
  {
    ...{ type: 'table', id: 'word', where: { field: 'total', atMost: 60 } },
    columns: OFFER,
    rows: [
      { cells: { name: 'a', price: 30, fees: 'included', tax: 0 } },
      { cells: { name: 'b', price: 40, fees: 'on request', tax: 1 } },
    ],
  },
  {
    ...{ type: 'list', id: 'days', where: { field: 'at', atLeast: '2027-03-10' } },
    rows: [
      { title: 'a', at: '2027-03-11', end: 3 },
      { title: 'b', end: 4 },
      { title: 'c', at: 'soon' },
      { title: 'd', at: '2027-03-01' },
    ],
  },
  { type: 'list', id: 'one', where: { field: 'end', atMost: 5, set: true }, rows: [{ title: 'a' }] },
  { type: 'list', id: 'left', where: { field: 'end', atMost: 5 }, rows: [{ title: 'a' }] },
]);

const DERIVED: { name: string; view: View; state?: State; today?: string }[] = [
  { name: 'two values', view: TWO, today: '2027-03-11' },
  { name: 'two values on another day', view: TWO, state: { extra: 400, when: '' }, today: '2027-03-24' },
  { name: 'two values without a clock', view: derive(TWO, {}, '2027-03-11').view, state: { extra: 0 } },
  {
    name: 'numbers too large to count with',
    view: viewOf([
      ...every('n'),
      stat('sum', {}, 'm'),
      { type: 'stat', id: 'by', value: { rule: 'per', a: 9e14, b: 0.001 } },
      { type: 'stat', id: 'side', value: { rule: 'left', a: '9.000.000.000.000.000 EUR', b: 1 } },
      { type: 'stat', id: 'fits', value: { rule: 'left', a: 1e15, b: 1 } },
      rows({ cells: { n: '9.000.000.000.000.000 EUR', m: 6e14 } }, { cells: { n: 4, m: 6e14 } }),
      {
        ...{
          type: 'table',
          id: 'wide',
          columns: [{ key: 'both', title: 'Both', kind: 'sum', of: ['x', 'y'] }],
        },
        rows: [{ cells: { x: 6e14, y: 6e14 } }, { cells: { x: 1, y: 2 } }],
      },
    ]),
  },
  {
    name: 'small numbers that are there, and what a computer leaves of a zero',
    view: viewOf([
      ...every('n'),
      { ...stat('sum', {}, 'dust'), id: 'dust' },
      { type: 'stat', id: 'less', value: { rule: 'left', a: 1e-10, b: 4e-10 } },
      { type: 'stat', id: 'nothing', value: { rule: 'left', a: 0.3, b: 0.3 } },
      rows(
        ...[
          [2e-10, 0.1],
          [-5e-10, 0.2],
          [1e-10, -0.3],
        ].map(([n = 0, dust = 0]) => ({ cells: { n, dust } })),
      ),
    ]),
  },
  {
    name: 'a small change in percent',
    view: viewOf([
      stat('change', { as: 'percent' }, 'n'),
      {
        ...{ type: 'chart', id: 'rows', kind: 'line', x: ['2025', '2026'] },
        series: [{ name: 'n', values: [20_000, 19_999.96] }],
      },
    ]),
  },
  { name: 'months by name', view: viewOf([...undated('n'), months('December', 'November', 'October')]) },
  { name: 'no dates', view: viewOf([...undated('n'), months('January', 'December')]) },
  {
    name: 'years as numbers',
    view: viewOf([...undated('n'), rows(...[2026, 2025].map((year, i) => ({ cells: { year, n: 9 - i } })))]),
  },
  {
    name: 'months by the size of the amount',
    view: viewOf([...undated('n'), months('January', 'December', 'February')]),
  },
  {
    name: 'two fields that say when',
    view: viewOf([
      ...undated('n'),
      rows(
        { cells: { month: 'Mar', season: '2025/26', n: 3 } },
        { cells: { month: 'Feb', season: '2026/27', n: 1 } },
      ),
    ]),
  },
  {
    name: 'an axis that runs down to now',
    view: viewOf([
      stat('change', {}, 'n'),
      stat('last', {}, 'n'),
      {
        ...{ type: 'chart', id: 'rows', kind: 'line', x: ['30 days', '20 days', '10 days'] },
        series: [{ name: 'n', values: [60, 45, 20] }],
      },
    ]),
  },
  {
    name: 'an axis without an order',
    view: viewOf([
      stat('change', {}, 'n'),
      {
        ...{ type: 'chart', id: 'rows', kind: 'line', x: ['Start', 'Now'] },
        series: [{ name: 'n', values: [1, 2] }],
      },
    ]),
  },
  {
    name: 'a cell that is no one number',
    view: viewOf([
      ...every('n'),
      rows({ cells: { n: '300 EUR' } }, { cells: { n: '2 x 30 EUR' } }),
      {
        ...{ type: 'table', id: 'wide' },
        columns: [
          { key: 'both', title: 'Both', kind: 'sum', of: ['x', 'y'] },
          { key: 'part', title: 'Part', kind: 'share', of: ['x'] },
        ],
        rows: [{ cells: { x: 6, y: '2 x 30' } }, { cells: { x: 1, y: 2 } }, { cells: { x: 1, y: 'open' } }],
      },
      {
        ...{
          type: 'table',
          id: 'unread',
          columns: [{ key: 'part', title: 'Part', kind: 'share', of: ['x'] }],
        },
        rows: [{ cells: { x: 6 } }, { cells: { x: '2 x 30' } }],
      },
    ]),
  },
  { name: 'months', view: viewOf([...undated('n'), months('2026-12', '2026-11', '2026-10')]) },
  {
    name: 'a month that has no date',
    view: viewOf([...undated('n'), months('2026-12', 'later', '2026-10')]),
  },
  {
    name: 'a day by the clock',
    view: viewOf([
      ...undated('n'),
      rows(
        { at: '18:00', cells: { n: 9 } },
        { at: '9:30', cells: { n: 4 } },
        { at: '12:00', cells: { n: 1 } },
      ),
    ]),
  },
  {
    name: 'along an axis',
    view: viewOf([
      stat('change', {}, 'Slept'),
      stat('last', {}, 'Steps'),
      {
        ...{ type: 'chart', id: 'rows', kind: 'bars', x: ['Mon', 'Tue', 'Wed'], unit: 'h' },
        series: [
          { name: 'Slept', values: [7, 5, null] },
          { name: 'Steps', values: [100, 200, 300], unit: 'steps' },
        ],
      },
    ]),
  },
  {
    name: 'thousands by a dot',
    view: viewOf([
      stat('sum', {}, 'n'),
      rows({ cells: { n: '1.450 EUR' } }, { cells: { n: '612,50 EUR' } }, { cells: { n: '1.200,00 EUR' } }),
    ]),
  },
  {
    name: 'two readings',
    view: viewOf([...every('n'), rows({ cells: { n: '1.450 km' } }, { cells: { n: '612 km' } })]),
  },
  {
    name: 'a foot of two currencies',
    view: viewOf([
      {
        ...{ type: 'table', id: 'rows', total: ['n', 'm', 'o'] },
        columns: ['n', 'm', 'o'].map((key) => ({ key, title: key, kind: 'money', unit: 'EUR' })),
        rows: [{ cells: { n: '480 USD', m: '€3', o: '' } }, { cells: { n: 210, m: 4 } }],
      },
    ]),
  },
  {
    name: 'whole rows',
    view: viewOf([...every('n'), rows({ cells: { n: 4 } }, { cells: { n: 0.1 } }, { cells: { n: 0.2 } })]),
  },
  {
    name: 'rows that are totals of others',
    view: viewOf([
      ...['sum', 'mean', 'max', 'min', 'change', 'count'].map((r) => stat(r, {}, 'cost')),
      { ...stat('share', { where: { field: 'item', is: 'A' } }, 'cost'), id: 'share' },
      { ...stat('count', { where: { field: 'cost', atLeast: 100 } }), id: 'large' },
      { type: 'stat', id: 'named', value: { rule: 'left', a: 'rows.all.cost', b: 'rows.tax.cost' } },
      {
        ...{ type: 'table', id: 'rows', total: ['cost'] },
        columns: [
          { key: 'item', title: 'Item' },
          { key: 'cost', title: 'Cost', unit: 'EUR' },
          { key: 'part', title: 'Part', kind: 'share', of: ['cost'] },
          { key: 'fit', title: 'Fit', kind: 'score', parts: [{ field: 'cost', good: 'low' }] },
        ],
        rows: [
          { id: 'a', cells: { item: 'A', cost: 60 }, readAt: '2027-03-01' },
          { id: 'b', cells: { item: 'B', cost: 140 }, isTotal: false },
          { id: 'tax', cells: { item: 'VAT', cost: 38 }, isTotal: true },
          { id: 'all', cells: { item: 'Total', cost: '238 EUR' }, isTotal: true },
        ],
      },
      {
        ...{ type: 'chart', id: 'bars', kind: 'bars', rows: 'rows', by: 'item' },
        series: [{ name: 'Cost', field: 'cost' }],
      },
      { type: 'calendar', id: 'week', kind: 'week', from: '2027-03-08', to: '2027-03-14', rows: 'days' },
      {
        ...{ type: 'list', id: 'days' },
        rows: [
          { title: 'Trip', at: '2027-03-09', end: 3 },
          { title: 'Total', at: '2027-03-12', end: 3, isTotal: true },
        ],
      },
    ]),
  },
  {
    name: 'gaps',
    view: viewOf([...every('n'), rows({ cells: { n: 4 } }, {}, { cells: { n: '' } }, { cells: { n: 7 } })]),
  },
  {
    name: 'no rows',
    view: viewOf([
      ...every('n'),
      stat('booked'),
      stat('free_from'),
      stat('nights'),
      stat('days'),
      stat('progress'),
      rows(),
    ]),
  },
  {
    name: 'two currencies',
    view: viewOf([...every('n'), rows({ cells: { n: '4 EUR' } }, { cells: { n: '5 USD' } })]),
  },
  {
    name: 'texts with one unit',
    view: viewOf([
      ...every('n'),
      rows({ cells: { n: '1,284.30 EUR' } }, { cells: { n: '€5' } }, { cells: { n: 3 } }),
    ]),
  },
  {
    name: 'one currency said one way',
    view: viewOf([
      ...every('n'),
      rows({ cells: { n: '1,284.30 EUR' } }, { cells: { n: '5 EUR' } }, { cells: { n: 3 } }),
    ]),
  },
  {
    name: 'a day',
    view: viewOf([
      ...[
        stat('booked'),
        stat('free_from'),
        stat('count'),
        stat('progress'),
        stat('progress', { as: 'percent' }),
      ],
      rows(
        { at: '10:00', until: '11:00', done: true },
        { at: '10:30', until: '12:00' },
        { at: '23:30', until: '00:15', state: 'done' },
        { at: '08:00' },
      ),
    ]),
  },
  {
    name: 'mixed zones',
    view: viewOf([
      stat('booked'),
      stat('free_from'),
      rows(
        { at: '2027-03-11T10:00Z', until: '2027-03-11T11:00Z' },
        { at: '2027-03-11T10:00', until: '2027-03-11T12:00' },
      ),
    ]),
  },
  {
    name: 'two zones',
    view: viewOf([
      stat('booked'),
      stat('free_from'),
      rows(
        { at: '2027-03-12T07:10+00:00', until: '2027-03-12T11:00+02:00' },
        { at: '2027-03-12T08:00Z', until: '2027-03-12T10:00Z' },
      ),
    ]),
  },
  {
    name: 'a stay in two places',
    view: viewOf([
      ...[stat('nights'), stat('days'), stat('last', { show: 'title' }, 'at')],
      { type: 'stat', id: 'range', value: { rule: 'nights', of: { block: 'week' } } },
      { type: 'calendar', id: 'week', kind: 'week', from: '2027-03-12', to: '2027-03-19', rows: 'rows' },
      rows({ at: '2027-03-15', until: '2027-03-19' }, { at: '2027-03-12', until: '2027-03-15' }, {}),
    ]),
  },
  {
    name: 'spans that overlap, touch, lie apart, end before they begin and last for ages',
    view: viewOf([
      ...['a', 'b', 'c', 'd', 'e'].flatMap((id) => [
        { ...stat('nights', { of: { block: id } }), id: `nights-${id}` },
        { ...stat('days', { of: { block: id } }), id: `days-${id}` },
      ]),
      ...[
        [
          { at: '2027-03-14', until: '2027-03-18' },
          { at: '2027-03-12', until: '2027-03-15' },
          { at: '2027-03-13', until: '2027-03-14' },
        ],
        [
          { at: '2027-03-12', until: '2027-03-15' },
          { at: '2027-03-15', until: '2027-03-17' },
          { at: '2027-03-18', until: '2027-03-20' },
        ],
        [
          { at: '2027-03-12', until: '2027-03-11' },
          { at: '2027-03-20', until: '2027-03-01' },
        ],
        [{ at: '2027-03-12' }, { at: '2027-03-12T18:30' }, { at: '2027-03-13', until: '2027-03-13' }, {}],
        [
          { at: '1000-01-01', until: '9999-12-31' },
          { at: '2027-03-12', until: '2027-03-15' },
        ],
      ].map((list, i) => ({ ...rows(...list), id: 'abcde'[i] })),
    ]),
  },
  {
    name: 'what is missing has the name of its column',
    view: viewOf([
      ...['cost', 'vat', 'nights', 'fit'].map((field) => ({
        ...stat('sum', { of: { block: 'table', field } }),
        id: field,
      })),
      ...[
        { id: 'left', a: 2040, b: { rule: 'sum', of: { block: 'table', field: 'cost' } } },
        { id: 'left_of_plan', a: 'plan', b: 'cost' },
        { id: 'either', a: 'cost', b: 'vat' },
        { id: 'cell', a: 'table.B.cost', b: 'cost' },
      ].map(({ id, a, b }) => ({ type: 'stat', id, value: { rule: 'left', a, b } })),
      { type: 'slider', id: 'plan', label: 'Plan', min: 0, max: 900, value: 600 },
      stat('sum', {}, 'end'),
      {
        type: 'table',
        id: 'table',
        columns: [
          { key: 'shop', title: 'Shop' },
          { key: 'cost', title: 'Cost, EUR', kind: 'money', unit: 'EUR' },
          { key: 'vat', title: 'VAT (19%)', kind: 'money', unit: 'EUR' },
          { key: 'nights', title: 'Nights Away', kind: 'number' },
          { key: 'fit', title: 'Fit', kind: 'number' },
        ],
        rows: [
          { cells: { shop: 'A', cost: 3, vat: 1, nights: 2, fit: 3 } },
          { cells: { shop: 'B', vat: 1, fit: 3 } },
          { cells: { shop: 'C', cost: 5, fit: 1 } },
        ],
      },
      rows({ end: 900 }, {}, { end: 40 }),
    ]),
  },
  { name: 'a part of a row that is not known', view: PARTS },
  { name: 'sums of one column twelve times', view: TWELVE_TIMES },
  { name: 'sums of all sums before them', view: allBefore(5) },
  { name: 'a column that a sum names twice', view: TWICE },
  { name: 'a word where a sum needs a number', view: words({ sort: '-total' }) },
  { name: 'a word where a sum needs a number, and no order', view: words({}) },
  {
    name: 'a word where a sum needs a number, and a score',
    view: words({}, [{ key: 'fit', title: 'Fit', kind: 'score', parts: [{ field: 'total', good: 'low' }] }]),
  },
  { name: 'rows that a filter cannot judge', view: OPEN },
  { name: 'what a table shows of sums that are not whole', view: SHOWN },
  { name: 'left and per beside total rows', view: BESIDE_TOTALS },
  { name: 'rows that a table leaves out unjudged', view: UNSHOWN },
  {
    name: 'rows that a table and a finger leave out unjudged',
    view: UNSHOWN,
    state: {
      'table:where': { field: 'fees', atMost: 3 },
      'days:where': { field: 'end', atMost: 5 },
      'word:where': { field: 'name', is: 'a' },
    },
  },
  {
    name: 'filters',
    view: viewOf([
      stat('count', { where: { field: 'n', atLeast: 5 } }),
      { ...stat('count', { where: { field: 'kind', oneOf: ['a', 'B'] } }), id: 'one_of' },
      { ...stat('count', { where: { field: 'kind', not: 'a' } }), id: 'not' },
      { ...stat('count', { where: { field: 'n', set: false } }), id: 'unset' },
      { ...stat('sum', { where: { field: 'kind', control: 'pick' } }, 'n'), id: 'chosen' },
      { ...stat('count', { where: { field: 'done', is: false } }), id: 'open' },
      {
        type: 'choice',
        id: 'pick',
        kind: 'chips',
        options: [
          { id: 'a', title: 'A' },
          { id: 'b', title: 'B' },
        ],
        value: ['b'],
      },
      rows(
        { cells: { n: 5, kind: 'A' }, done: true },
        { cells: { n: 4, kind: 'b' } },
        { cells: { kind: 'c' } },
        { cells: { n: 6, kind: 'b' } },
      ),
    ]),
    state: { pick: ['a'] },
  },
  {
    name: 'weights moved',
    view: bareView(fixture('08').view),
    state: { w_price: 0, w_quiet: 100, w_run: 10 },
  },
  {
    name: 'no weight at all',
    view: bareView(fixture('08').view),
    state: { w_price: 0, w_quiet: 0, w_run: 0 },
  },
  ...fixtures.map((f) => ({ name: f.file, view: bareView(f.view) })),
  {
    name: 'what stood on rows that were left out',
    view: viewOf([
      {
        type: 'left_out',
        id: 'shops',
        was: 'board',
        why: 'not_yet',
        text: 'The shops can’t be shown here yet.',
      },
      {
        type: 'stat',
        id: 'sum',
        value: { rule: 'sum', of: { block: 'shops', field: 'cost' }, result: 12.5, unit: 'EUR' },
      },
      {
        type: 'chart',
        id: 'line',
        kind: 'bars',
        rows: 'shops',
        by: 'shop',
        x: ['A'],
        series: [{ name: 'Cost', field: 'cost', values: [12.5] }],
      },
      {
        type: 'calendar',
        id: 'days',
        kind: 'week',
        from: '2027-03-08',
        to: '2027-03-14',
        rows: 'shops',
        marks: ['2027-03-09'],
      },
    ]),
  },
];

const SORTS: { rows: JsonObject[]; by: string }[] = [
  { rows: [{ n: 3 }, { n: 10 }, {}, { n: -1 }, { n: 3 }], by: 'n' },
  { rows: [{ n: 3 }, { n: 10 }, {}, { n: -1 }, { n: 3 }], by: '-n' },
  { rows: [{ n: 'Émile' }, { n: 'zoe' }, { n: 'Ade' }, { n: 'ade 2' }, { n: '' }], by: 'n' },
  { rows: [{ n: '18:00' }, { n: '9:30' }, { n: '10:00' }], by: 'n' },
  { rows: [{ n: '2027-03-11' }, { n: '2027-02-28T10:00' }, { n: '2027-03-11T08:00' }], by: '-n' },
];

const quiz = fixture('09b').view.blocks[0];
if (quiz?.type !== 'choice') throw new Error('the quiz fixture has no quiz');

const TAPS: { name: string; view: string; state: State; op: LocalOp; seed?: number }[] = [
  { name: 'sort', view: '01', state: {}, op: { op: 'sort', block: 'five', field: '-gain' } },
  {
    name: 'sort again',
    view: '01',
    state: { 'five:sort': '-gain' },
    op: { op: 'sort', block: 'five', field: '-gain' },
  },
  {
    name: 'filter',
    view: '02',
    state: {},
    op: { op: 'filter', block: 'reminders', where: { field: 'due', is: true } },
  },
  { name: 'a tab', view: '04', state: {}, op: { op: 'show', block: 'parts', to: 'costs' } },
  { name: 'a day', view: '02', state: {}, op: { op: 'show', block: 'day', to: '2027-03-12' } },
  { name: 'set past the end', view: '03', state: {}, op: { op: 'set', block: 'bad', to: 12.4 } },
  { name: 'set a choice', view: '03', state: {}, op: { op: 'set', block: 'before', to: 'wine' } },
  { name: 'set a choice to nothing', view: '03', state: {}, op: { op: 'set', block: 'before', to: '' } },
  { name: 'set between two steps', view: '03', state: {}, op: { op: 'set', block: 'bad', to: 3.5 } },
  {
    name: 'reset a form',
    view: '08',
    state: { w_price: 3, w_run: 4, other: 1 },
    op: { op: 'reset', block: 'matters' },
  },
  { name: 'an empty form', view: '03', state: { bad: 9 }, op: { op: 'reset', block: 'form', to: 'empty' } },
  { name: 'shuffle seats', view: '05', state: {}, op: { op: 'shuffle', block: 'room' }, seed: 7 },
  { name: 'shuffle a list', view: '13', state: {}, op: { op: 'shuffle', block: 'turns' }, seed: 1 },
  { name: 'open changes nothing', view: '01', state: { a: 1 }, op: { op: 'open' } },
  {
    name: 'a block that is not there',
    view: '01',
    state: { a: 1 },
    op: { op: 'sort', block: 'gone', field: 'x' },
  },
];

/** Lists and tables with total rows among theirs, which stand below what is sorted and are none of the hidden ones. */
const BILL = viewOf([
  {
    ...{ type: 'list', id: 'bill', unit: 'EUR' },
    rows: [
      ...[60, 140, 90, 210, 30].map((end, i) => ({ id: `r${i}`, title: `Item ${i}`, end })),
      { id: 'sub', title: 'Subtotal', end: 530, isTotal: true },
      { id: 'all', title: 'Total', end: 630.7, isTotal: true },
    ],
  },
]);
/** Fewer rows than a card has room for, and more totals. */
const NET = viewOf([
  {
    ...{ type: 'list', id: 'bill', unit: 'EUR' },
    rows: [
      { id: 'a', title: 'Work', end: 900 },
      ...['Net', 'VAT', 'Tip', 'Total'].map((title, i) => ({
        id: `t${i}`,
        title,
        end: 900 + i,
        isTotal: true,
      })),
    ],
  },
]);
/** Offers of which nobody knows all: they stand below the whole ones, and no range on a card holds their numbers. */
const OFFERS = derive(
  viewOf([
    {
      ...{ type: 'table', id: 'bill' },
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
        { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
        { key: 'end', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees'] },
      ],
      rows: [60, 140, 90, 210, 30, 120].map((price, i) => ({
        id: `r${i}`,
        cells: { name: `Offer ${i}`, price, ...(i % 4 === 0 ? {} : { fees: 5 }) },
      })),
    },
  ]),
).view;
const STANDING: State[] = [
  {},
  { 'bill:sort': '-end' },
  { 'bill:where': { field: 'end', atLeast: 100 } },
  { 'bill:where': { field: 'end', atMost: 1 } },
  { 'bill:where': { field: 'fees', atMost: 5, not: 5 } },
  { 'bill:order': ['all', 'r4', 'r0'] },
];

const CARDS: { view: string; state?: State; now?: string }[] = [
  ...fixtures.map((f) => ({ view: f.file.slice(0, 3), now: f.now })),
  { view: '02', now: '2027-03-11T17:00' },
  { view: '02', now: '2027-03-11T23:00' },
  { view: '08', state: { w_price: 0, w_quiet: 100, w_run: 0 } },
  { view: '01', state: { 'five:sort': 'gain' } },
];

function quizSteps(): Json {
  const steps: Json[] = [];
  let state: State = {};
  // Right, wrong, right, right, wrong; then the two missed again, one of them wrong once more.
  for (const option of [0, 0, 0, 1, 1, 1, 2, 0]) {
    state = answered(quiz as never, state, option);
    const shown = quizOf(quiz as never, state);
    state = tapped(fixture('09b').view, state, { op: 'next', block: 'ask' });
    steps.push(json({ option, shown, after: quizOf(quiz as never, state), state }));
  }
  return steps;
}

/** A week with one visit in it, or none: its days are seven either way, also where they divide something. */
const weekOf = (...events: object[]): View => {
  const days = { rule: 'days', of: { block: 'week' } };
  const visits = { ...days, where: { field: 'title', is: 'Visit' } };
  const per = (id: string, b: object): object => ({
    type: 'stat',
    id,
    value: { rule: 'per', a: '700 EUR', b },
  });
  return viewOf([
    ...[
      { type: 'stat', id: 'days', value: days },
      { type: 'stat', id: 'visits', value: visits },
    ],
    ...[per('day', days), per('night', { ...days, rule: 'nights' }), per('visit', visits)],
    { type: 'calendar', id: 'week', kind: 'week', from: '2027-03-01', to: '2027-03-07', events },
  ]);
};
/** Offers in two currencies, of which a choice shows one: each figure is in that of the rows that stand. */
const REGIONS = viewOf([
  ...[
    { type: 'stat', id: 'sum', value: { rule: 'sum', of: { block: 'offers' } } },
    { type: 'stat', id: 'called', value: { rule: 'sum', of: { block: 'offers' }, unit: 'EUR so far' } },
    { type: 'stat', id: 'least', value: { rule: 'min', of: { block: 'offers', field: 'end' } } },
    { type: 'stat', id: 'left', value: { rule: 'left', a: { rule: 'sum', of: { block: 'offers' } }, b: 5 } },
    {
      ...{ type: 'stat', id: 'night' },
      value: { rule: 'per', a: { rule: 'sum', of: { block: 'offers' } }, b: '5 nights' },
    },
  ],
  {
    type: 'choice',
    id: 'region',
    kind: 'segments',
    options: [{ title: 'Europe' }, { title: 'US' }],
    value: ['Europe'],
  },
  {
    ...{ type: 'list', id: 'offers', unit: 'EUR', where: { field: 'region', control: 'region' } },
    rows: [
      { title: 'a', end: 10, cells: { region: 'Europe' } },
      { title: 'b', end: '25 USD', cells: { region: 'US' } },
    ],
  },
]);
const inRegion = (view: View, region: string): View => derive(view, { region: [region] }).view;
const COSTS = viewOf([
  {
    ...{ type: 'table', id: 't', total: ['cost'] },
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
    ],
    rows: [{ cells: { name: 'a', cost: 30 } }, { cells: { name: 'b', cost: 60 } }],
  },
]);
/** Months that were drawn while a visit was in March, and one whose dot no row has drawn. */
const MOVED = viewOf([
  ...[{ rows: 'visits' }, { events: [{ at: '2027-04-01T10:00', title: 'Visit' }] }, {}].map((own, i) => ({
    ...{ type: 'calendar', id: `m${i}`, kind: 'month', from: '2027-03-01', to: '2027-03-31' },
    ...{ marks: ['2027-03-17'], ...own },
  })),
  { type: 'list', id: 'visits', rows: [{ title: 'Visit', at: '2027-04-01T10:00' }] },
]);
/** What a finger or a change leaves of figures that were worked out before. */
const SINCE: typeof DERIVED = [
  {
    name: 'the days of a week divide what a week costs',
    view: weekOf({ at: '2027-03-02T09:00', title: 'Visit' }),
  },
  { name: 'the days of a week without an event', view: weekOf() },
  { name: 'offers of the one region', view: REGIONS },
  {
    name: 'offers of the other region, from a view worked out for the one',
    view: inRegion(REGIONS, 'Europe'),
    state: { region: ['US'] },
  },
  {
    name: 'offers of the one region again',
    view: inRegion(inRegion(REGIONS, 'Europe'), 'US'),
    state: { region: ['Europe'] },
  },
  {
    name: 'no foot under the rows that a finger chose',
    view: derive(COSTS).view,
    state: { 't:where': { field: 'cost', atMost: 40 } },
  },
  { name: 'a visit that has gone to another month', view: MOVED },
];

/** What stands on a board, a plan and in a tree after a finger has moved it, with the numbers that count it. */
const TIERS = viewOf([
  ...['s', 'a', 'b'].map((lane) => ({
    ...{ type: 'stat', id: `in_${lane}` },
    value: { rule: 'count', of: { block: 'tiers' }, where: { field: 'lane', is: lane.toUpperCase() } },
  })),
  {
    ...{ type: 'board', id: 'tiers' },
    lanes: [
      {
        ...{ id: 's', title: 'S' },
        tokens: [
          { id: 'forno', title: 'Forno', pick: true },
          { id: 'lupa', title: 'Lupa' },
        ],
      },
      {
        ...{ id: 'a', title: 'A' },
        tokens: [
          { id: 'dough', title: 'Dough', cells: { visits: 1 } },
          { id: 'nonna', title: 'Nonna' },
          { id: 'oven', title: 'Oven' },
        ],
      },
      { title: 'B', tokens: [{ title: 'Slice' }, { title: 'Slice' }, { title: ':)' }] },
    ],
  },
]);
const BRANCHES = {
  ...{ type: 'tree', id: 'line' },
  nodes: [
    { id: 'a', title: 'Ask', detail: 'By phone', round: 'First', to: 'c' },
    { id: 'b', title: 'Buy', done: true, to: 'c' },
    { id: 'c', title: 'Cook', pick: true, round: 'Last' },
  ],
};
const ARRANGED: typeof DERIVED = [
  ...(
    [
      ['a thing in another lane', [':s', 'forno', 'dough', 'lupa', ':a', 'nonna', 'oven', ':2']],
      ['a lane that was emptied', [':a', 'forno', 'lupa']],
      ['a lane and a thing that are gone', [':gone', 'oven', 'left', ':s', 'nonna']],
      ['a board that was shuffled', ['oven', 'Slice', 'forno', 'gone', 'dough']],
      ['two of one name, and one that is called like a mark', [':s', 'Slice', ':)', ':2', 'Slice', 'Slice']],
      ['nothing that is there', ['gone', ':gone']],
      ['no order at all', []],
    ] as [string, string[]][]
  ).map(([name, order]) => ({ name, view: TIERS, state: { 'tiers:order': order } })),
  {
    name: 'two at a table who changed places, and one who is gone',
    view: fixture('05').view,
    state: { 'room:order': ['noor', 'left', 'ilse', 'kim'] },
  },
  ...(['chain', 'family', 'cup'] as const).map((kind) => ({
    name: `the boxes of a ${kind}`,
    view: viewOf([{ ...BRANCHES, kind }]),
    state: { 'line:order': ['c', 'b', 'a'] },
  })),
  { name: 'an order that is none', view: TIERS, state: { 'tiers:order': 'forno' } },
];

export function buildVectors(): JsonObject {
  const scale = fixture('08').view.blocks.find((b) => b.id === 'w_price');
  if (scale?.type !== 'slider') throw new Error('no slider');
  const wave = Array.from({ length: 2000 }, (_, i) => (i % 97 === 5 ? null : ((i * 7919) % 1009) - 500));
  return {
    amounts: AMOUNTS.map((text) => ({ text, ...(json(amountOf(text) ?? { n: null }) as JsonObject) })),
    orders: LABELS.map((labels) => ({ labels, is: json(placesIn(labels)) })),
    moments: MOMENTS.map((text) => ({ text, is: json(momentOf(text)) })),
    clocks: ['2027-03-11T18:30', '05:40', 'noon'].map((text) => ({ text, is: clockOf(text) })),
    says: SAYS.map(([n, unit, decimals]) => ({
      n,
      unit,
      ...(decimals === undefined ? {} : { decimals }),
      is: sayAmount(n, unit, decimals),
    })),
    spans: [0, 5, 59, 60, 255, 1445].map((minutes) => ({ minutes, is: saySpan(minutes) })),
    ages: [0, 59_999, 60_000, 1_740_000, 3_600_000, 10_800_000, 172_800_000, -5].map((ms) => ({
      now: 1_800_000_000_000 + ms,
      asOf: 1_800_000_000_000,
      is: sayAge(1_800_000_000_000 + ms, 1_800_000_000_000),
    })),
    derived: [...DERIVED, ...SINCE, ...ARRANGED].map(({ name, view, state = {}, today }) => {
      const out = derive(view, state, today);
      const stats = out.view.blocks.filter((b) => b.type === 'stat');
      const said = stats.map((b) => [b.id, sayValue(b.value, b.unit)]);
      const missing = stats.flatMap((b) => {
        const said = sayMissing(b.value, out.view);
        return said === '' ? [] : [[b.id, said]];
      });
      // What each sum inside a row lacks, by "block.row.column".
      const lacks = out.view.blocks.flatMap((b) =>
        b.type !== 'table'
          ? []
          : b.rows.flatMap((r, i) =>
              b.columns.flatMap((c) => {
                const said = sayLack(b, r.cells, c.key);
                return said === '' ? [] : [[`${b.id}.${i}.${c.key}`, said]];
              }),
            ),
      );
      return {
        name,
        view: json(view),
        state,
        ...(today === undefined ? {} : { today }),
        out: json(out.view),
        faults: json(out.faults),
        said: Object.fromEntries(said) as JsonObject,
        missing: Object.fromEntries(missing) as JsonObject,
        lacks: Object.fromEntries(lacks) as JsonObject,
        unshown: Object.fromEntries(
          out.view.blocks.flatMap((b) => {
            const said = sayUnshown(out.view, b, { ...stateOf(out.view), ...state });
            return said === '' ? [] : [[b.id, said]];
          }),
        ),
      };
    }),
    sorts: SORTS.map(({ rows: list, by }) => ({ rows: list, by, is: sorted(list, by) })),
    shuffles: [0, 1, 42].map((seed) => ({
      seed,
      ids: ['Kim', 'Noor', 'Tam', 'Müller', '日本'],
      is: shuffled(['Kim', 'Noor', 'Tam', 'Müller', '日本'], seed),
    })),
    words: [0, 19.9, 20, 55, 78, 100].map((value) => ({ value, is: wordOf(scale, value) })),
    tints: [
      [null, 10],
      [0, 10],
      [1, 10],
      [2.5, 10],
      [2.6, 10],
      [10, 10],
      [12, 10],
    ].map(([v = null, max]) => ({ value: v, max: max ?? 0, is: tintOf(v, max ?? 0) })),
    firsts: ['1w', '1m', '3m', 'all', '2d'].map((span) => {
      const x = Array.from({ length: 120 }, (_, i) =>
        new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10),
      );
      return { x, span, is: firstOf(x, span) };
    }),
    thinned: { values: wave, max: 400, is: thinned(wave) },
    quiz: quizSteps(),
    held: [
      ['04', 'paid', 5],
      ['03', 'bad', -2],
      ['03', 'bad', '7'],
    ].map(([view, block, value]) => ({
      view: String(view),
      block: String(block),
      value: value ?? null,
      is: held(fixture(String(view)).view, String(block), value ?? null),
    })),
    chosen: [
      [{}, 'stress'],
      [{}, 'wine'],
      [{ before: [] }, 'wine'],
    ].map(([state, option]) => {
      const block = fixture('03').view.blocks.find((b) => b.id === 'before');
      return {
        state: state as State,
        option: option as string,
        is: chosen(block as never, state as State, option as string),
      };
    }),
    taps: TAPS.map(({ name, view, state, op, seed = 0 }) => ({
      name,
      view,
      state,
      op: json(op),
      seed,
      is: tapped(fixture(view).view, state, op, seed),
    })),
    totals: [BILL, NET, OFFERS].map((view) => ({
      view: json(view),
      cases: STANDING.map((state) => {
        const [block] = view.blocks;
        if (block === undefined) throw new Error('no block');
        const rowIndexes = standing(view, block, state).map((r) => r.index);
        const unshown = sayUnshown(view, block, { ...stateOf(view), ...state });
        return { state, rows: rowIndexes, groups: json(cutRows(view, block, { state })), unshown };
      }),
    })),
    cards: CARDS.map(({ view: start, state = {}, now }) => {
      const view = derive(fixture(start).view, state).view;
      const blocks = cardBlocks(view, state);
      const cuts = view.blocks
        .filter((b) => blocks.includes(b.id) && ['list', 'table', 'timeline', 'calendar'].includes(b.type))
        .map((b) => ({
          block: b.id,
          groups: json(cutRows(view, b, { state, ...(now === undefined ? {} : { now }) })),
        }));
      return { view: start, state, ...(now === undefined ? {} : { now }), blocks, cuts };
    }),
  };
}

if (import.meta.filename === process.argv[1]) {
  writeFileSync(pathOf(FILE), `${JSON.stringify(buildVectors())}\n`);
}
