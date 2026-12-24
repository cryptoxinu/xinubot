import { writeFileSync } from 'node:fs';
import type { Json, JsonObject, LocalOp, View } from '@xinu/proto';
import { cardBlocks, cutRows } from '../../src/views/cut.ts';
import { derive, sayValue } from '../../src/views/derive.ts';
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
import type { State } from '../../src/views/rows.ts';
import { bareView, fixture, fixtures, pathOf, viewOf } from './support.ts';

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
  ] as [number, string, number?][]),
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

const DERIVED: { name: string; view: View; state?: State }[] = [
  {
    name: 'whole rows',
    view: viewOf([...every('n'), rows({ cells: { n: 4 } }, { cells: { n: 0.1 } }, { cells: { n: 0.2 } })]),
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

export function buildVectors(): JsonObject {
  const scale = fixture('08').view.blocks.find((b) => b.id === 'w_price');
  if (scale?.type !== 'slider') throw new Error('no slider');
  const wave = Array.from({ length: 2000 }, (_, i) => (i % 97 === 5 ? null : ((i * 7919) % 1009) - 500));
  return {
    amounts: AMOUNTS.map((text) => ({ text, ...(json(amountOf(text) ?? { n: null }) as JsonObject) })),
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
    derived: DERIVED.map(({ name, view, state = {} }) => {
      const out = derive(view, state);
      const said = out.view.blocks.flatMap((b) =>
        b.type === 'stat' ? [[b.id, sayValue(b.value, b.unit)]] : [],
      );
      return {
        name,
        view: json(view),
        state,
        out: json(out.view),
        faults: json(out.faults),
        said: Object.fromEntries(said) as JsonObject,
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
