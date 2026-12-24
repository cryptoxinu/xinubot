import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { fallbackOf } from '../../src/views/fallback.ts';
import { context, viewOf } from './support.ts';

/** Three things that make 785 EUR. No table says that it adds them up. */
const COSTS = {
  ...{ type: 'table', id: 'costs', title: 'What it cost' },
  columns: [
    { key: 'what', title: 'What' },
    { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
  ],
  rows: [
    { id: 'f', cells: { what: 'Flight', cost: 310 } },
    { id: 'h', cells: { what: 'Hotel', cost: 400 } },
    { id: 't', cells: { what: 'Train', cost: 75 } },
  ],
};
const LIST = {
  ...{ type: 'list', id: 'shops', title: 'By shop' },
  rows: [
    { title: 'Bakery', end: '310 EUR', done: true },
    { title: 'Market', end: '475 EUR' },
  ],
};
const check = (...blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, context());
const codes = (c: ViewCheck): string[] => c.faults.map((f) => f.code);
const text = (said: string): object => ({ type: 'text', id: 'said', text: said });

/** The same view sent again after it was sent back. */
const again = (...blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, { ...context(), last: true });
const stat = (label: string, value: Json, more: object = {}): object => ({
  ...{ type: 'stat', id: 'sum', label, value },
  ...more,
});
const list = (rows: [string, Json][], more: object = {}): object => ({
  ...{ type: 'list', id: 'l', title: 'Costs' },
  rows: rows.map(([title, end]) => ({ title, end })),
  ...more,
});
const THREE = list([
  ['Rent', '480 EUR'],
  ['Food', '210 EUR'],
  ['Trains', '95 EUR'],
]);
/** Every string of the view that the apps get. */
const drawn = (c: ViewCheck): string => JSON.stringify(c.view?.blocks);

describe('view.agree: a total that a bot typed', () => {
  for (const [label, value, unit] of [
    ['Total', '900 EUR', undefined],
    ['Total', 900, 'EUR'],
    ['Grand total', '900EUR', undefined],
    ['In total', 'EUR 900', undefined],
    ['Summe', '900 €', undefined],
    ['Gesamt', '1.900,00 EUR', undefined],
    ['Insgesamt', 900, '€'],
  ] as const)
    for (const rows of [COSTS, LIST, THREE])
      it(`"${label}" over ${value} is asked about once and then stands`, () => {
        const sum = stat(label, value, unit === undefined ? {} : { unit });
        const { faults, ok } = check(rows, sum);
        assert.equal(ok, false);
        assert.deepEqual(
          faults.map((f) => [f.path, f.code]),
          [['blocks.sum.value', 'wrong_number']],
        );
        assert.match(faults[0]?.says ?? '', /900 (EUR|€).*785 EUR.*\{"rule":"sum","of":\{"block":/);
        const second = again(rows, sum);
        assert.deepEqual([second.faults, second.leftOut, second.mended], [[], [], []]);
        const block = second.view?.blocks.find((b) => b.id === 'sum');
        assert.ok(block?.type === 'stat');
        assert.equal(block.value, value);
        assert.match(second.look ?? '', /785 EUR/);
      });

  it('asks in any unit, and about the row of a total too', () => {
    const food = list([
      ['Oats', '385 kcal'],
      ['Rice', '400 kcal'],
    ]);
    assert.deepEqual(codes(check(food, stat('Total', '900 kcal'))), ['wrong_number']);
    const rows = [...COSTS.rows, { id: 's', cells: { what: 'Total', cost: 900 } }];
    const found = check({ ...COSTS, rows });
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [['blocks.costs.rows[3].cost', 'wrong_number']],
    );
    const second = again({ ...COSTS, rows, total: ['cost'] });
    assert.deepEqual([second.faults, second.leftOut], [[], []]);
    assert.match(drawn(second), /"cost":900/);
    assert.doesNotMatch(drawn(second), /1685/);
  });

  it('counts a total that stands with no other rows', () => {
    const rows = [...COSTS.rows, { id: 's', cells: { what: 'Total', cost: 900 } }];
    const second = again({ ...COSTS, rows }, stat('Spent', { rule: 'sum', of: 'costs.cost' }));
    assert.match(drawn(second), /"result":785/);
  });

  const RIGHT: [string, Json, object][] = [
    ['Gesamtbudget', '1.000 EUR', THREE],
    ['Gesamtmiete', '900 EUR', THREE],
    ['Total budget', '1,000 EUR', THREE],
    ['Total last year', '640 EUR', THREE],
    ['Total spent', '5,400 EUR', { ...THREE, title: 'The three largest' }],
    ['Total', '5,400 EUR', { ...THREE, more: '12 more' }],
    ['Spent so far', '120 EUR', { ...THREE, title: 'Planned' }],
    ['Kosten', '900 EUR', { ...THREE, title: 'Rabatte' }],
    ['Total price', '1,299 EUR', { ...THREE, title: 'Extras' }],
    ['Average price', '210 EUR', { ...THREE, title: 'The three cheapest' }],
    ['Highest offer', '520 EUR', THREE],
    ['Tasks', 14, { ...THREE, more: '12 more' }],
    ['Total', '900 USD', THREE],
  ];
  for (const [label, value, rows] of RIGHT)
    it(`"${label}" over ${JSON.stringify(value)} is drawn as it was sent`, () => {
      const found = check(rows, stat(label, value));
      assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
      const block = found.view?.blocks.find((b) => b.id === 'sum');
      assert.ok(block?.type === 'stat');
      assert.equal(block.value, value);
    });

  it('asks nothing where a row is not read, or two lists could be meant', () => {
    const open = list([
      ['Rent', '480 EUR'],
      ['Food', 'not known'],
    ]);
    assert.deepEqual(codes(check(open, stat('Total', '900 EUR'))), []);
    assert.deepEqual(codes(check(THREE, COSTS, stat('Total', '900 EUR'))), []);
  });

  const SENTENCES = [
    'Flat and food together cost 690 EUR.',
    'You have paid a deposit of 150 EUR.',
    'Your budget is 1,000 EUR in total.',
    '785 EUR, or 392.50 EUR each.',
    'Kim paid 300 EUR, you paid 485 EUR.',
    'With breakfast it comes to 900 EUR.',
    'In total 900 EUR if you take the early flight.',
    'Du hast 1.900 EUR bezahlt.',
    'The trip costs 900 EUR.',
    'You have paid 900 EUR in total, over your limit of 800 EUR. Do not book more.',
  ];
  for (const said of SENTENCES)
    for (const kind of [undefined, 'warning'])
      it(`"${said}" is drawn as it was sent${kind === undefined ? '' : ', and as a warning'}`, () => {
        const found = check(THREE, { type: 'text', id: 'said', text: said, ...(kind ? { kind } : {}) });
        assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
        const block = found.view?.blocks.find((b) => b.id === 'said');
        assert.ok(block?.type === 'text');
        assert.deepEqual([block.text, block.kind], [said, kind]);
      });

  for (const said of ['The trip costs 900 EUR.', 'That makes 900 EUR.', 'In total EUR 900.', 'Summe: 900 €'])
    it(`"${said}" is one line to look at, with both numbers`, () => {
      const { look } = check(THREE, text(said));
      assert.match(look ?? '', /^blocks\.said\.text says 900 EUR, and the rows of l make 785 EUR/);
    });

  it('names a title over another foot, in any unit, and changes neither', () => {
    const { look, view } = checkView(
      { ...viewOf([{ ...COSTS, total: ['cost'] }]), title: 'Trip, 900 EUR' },
      context(),
    );
    assert.match(look ?? '', /^title says 900 EUR/);
    assert.equal(view?.title, 'Trip, 900 EUR');
  });

  it('names two numbers of one thing, and no more than one line for all', () => {
    const found = check(
      THREE,
      { ...list([['Rent', '500 EUR']]), id: 'again', aside: '4' },
      text('That makes 900 EUR.'),
    );
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.equal(found.look?.split('\n').length, 1);
  });

  it('tells which figures were typed, and draws its own where a rule was named', () => {
    const found = check(
      stat('Budget', 1200, { id: 'budget', unit: 'EUR' }),
      stat('Left', 415, { id: 'left', unit: 'EUR' }),
      { ...COSTS, total: ['cost'] },
      text('That makes 785 EUR.'),
      stat('Spent', { rule: 'sum', of: 'costs.cost', result: 800 }),
    );
    assert.deepEqual([codes(found), found.mended], [[], []]);
    assert.deepEqual(
      found.typed?.toSorted((a, b) => a.path.localeCompare(b.path)),
      [
        { path: 'blocks.left.value' },
        { path: 'blocks.said.text' },
        { path: 'blocks.sum.value', sent: 800, is: 785 },
      ],
    );
    assert.match(drawn(found), /"result":785/);
  });

  it('holds what is left, and the days to a date, against what the view says itself', () => {
    const left = check(THREE, stat('Left of 1,000 EUR', '415 EUR'));
    assert.deepEqual([left.faults, left.typed], [[], [{ path: 'blocks.sum.value' }]]);
    assert.match(left.look ?? '', /less the rows of l is 215 EUR/);
    const days = check({
      ...{ type: 'list', id: 'soon' },
      rows: [{ title: 'Flight', at: '2027-03-23', end: 'in 27 days' }],
    });
    assert.deepEqual(days.faults, []);
    assert.match(days.look ?? '', /says 27 days, and it is 12 days to 2027-03-23/);
    assert.match(drawn(days), /in 27 days/);
  });
});

describe('view.agree: the unit of a number that code works out', () => {
  const own = (value: object, more: object = {}): object => stat('X', value as Json, { id: 's', ...more });
  const of = { block: 'costs', field: 'cost' };
  for (const [name, block] of [
    ['a sum in USD over EUR', own({ rule: 'sum', of, unit: 'USD' })],
    ['a sum in nights over EUR', own({ rule: 'sum', of, unit: 'nights' })],
    ['a stat in USD over EUR', own({ rule: 'sum', of }, { unit: 'USD' })],
    ['the dearest in USD', own({ rule: 'max', of, unit: '$' })],
    ['what is left in USD', own({ rule: 'left', a: '1000 EUR', b: { rule: 'sum', of }, unit: 'USD' })],
  ] as const)
    it(`${name} is sent back`, () => {
      const found = check(COSTS, block);
      assert.deepEqual(codes(found), ['other_unit']);
      assert.match(found.faults[0]?.says ?? '', /EUR/);
    });

  for (const unit of ['EUR', '€', 'euros', 'EUR so far', 'EUR a month'])
    it(`"${unit}" is the unit of the rows`, () => {
      assert.deepEqual(codes(check(COSTS, own({ rule: 'sum', of, unit }))), []);
    });

  it('may be named where the rows name none', () => {
    const rows = [{ title: 'A', cells: { n: 3 } }];
    const found = check({ type: 'list', id: 'l', rows }, own({ rule: 'sum', of: 'l.n', unit: 'loaves' }));
    assert.deepEqual(codes(found), []);
  });

  it('is one for a column: the foot of 480 USD and 210 EUR is no 690', () => {
    const rows = [
      { cells: { what: 'Flight', cost: '480 USD' } },
      { cells: { what: 'Hotel', cost: '210 EUR' } },
    ];
    const found = check({ ...COSTS, rows, total: ['cost'] });
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [['blocks.costs.total', 'mixed_units']],
    );
  });

  it('of a column is that of its cells', () => {
    const rows = [{ cells: { what: 'Flight', cost: '480 USD' } }, { cells: { what: 'Bus', cost: '3 USD' } }];
    assert.deepEqual(codes(check({ ...COSTS, rows })), ['other_unit']);
  });
});

describe('view.fallback: what is not known is said in words', () => {
  const rows = [...COSTS.rows, { id: 'x', cells: { what: 'Ferry', cost: null } }];

  it('beside a sum and at the foot of a table', () => {
    const { view } = check(
      { type: 'stat', id: 'sum', label: 'Spent', value: { rule: 'sum', of: 'costs.cost' } },
      { ...COSTS, rows, total: ['cost'] },
    );
    assert.ok(view);
    assert.match(fallbackOf({ ...view, lead: 'sum' }), /Spent: 785 EUR \(1 not known\)/);
    assert.match(fallbackOf({ ...view, lead: 'costs' }), /Cost in all: 785 EUR \(1 not known\)/);
  });

  it('and a count of days is told by its date, which stays true', () => {
    const { view } = check({
      type: 'stat',
      id: 'go',
      label: 'Flight',
      value: { rule: 'until', a: '2027-03-23' },
    });
    assert.ok(view);
    assert.match(fallbackOf(view), /Flight: 2027-03-23/);
  });
});
