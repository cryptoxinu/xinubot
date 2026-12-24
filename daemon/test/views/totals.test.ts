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

describe('view.agree: a total that a bot typed', () => {
  for (const said of [
    'In total 900 EUR.',
    'You have spent 900 EUR',
    'You have spent €900 so far.',
    'Together that comes to 900 EUR for the whole trip.',
    'Summe: 900 EUR',
    'Insgesamt 900 €.',
    'Ihr habt 1.900,00 EUR ausgegeben.',
    'Du hast 1.900 EUR bezahlt.',
  ])
    for (const rows of [COSTS, LIST])
      it(`"${said}" beside a ${rows.type} that makes 785 EUR is sent back`, () => {
        const found = check(rows, text(said));
        assert.deepEqual(codes(found), ['wrong_number']);
        assert.match(found.faults[0]?.says ?? '', /785 EUR/);
      });

  for (const said of [
    'In total 785 EUR.',
    'You have spent €785.00 so far.',
    'Insgesamt 785 €.',
    'In total about 800 EUR.',
    'You have spent 300 EUR on food at home.',
    'With breakfast it comes to 900 EUR.',
    'In total 900 EUR if you take the early flight.',
    'A year costs 9,400 EUR.',
    'Kim paid 40 EUR.',
    'You paid 310 EUR for the flight.',
    'In total 785 USD at one to one.',
  ])
    it(`"${said}" beside a table that makes 785 EUR stays`, () => {
      const found = check(COSTS, text(said));
      assert.deepEqual([codes(found), found.mended], [[], []]);
    });

  it('knows the sum of the ticked rows and of a group, and that offers to choose from make no sum', () => {
    assert.deepEqual(codes(check(LIST, text('You have paid 310 EUR so far.'))), []);
    const offers = {
      ...COSTS,
      columns: COSTS.columns.map((c, i) => (i === 1 ? { ...c, decides: true } : c)),
    };
    assert.deepEqual(codes(check(offers, text('In total 900 EUR.'))), []);
  });

  for (const label of ['Spent so far', 'Summe', 'Spent', 'Gesamtkosten', 'Total cost', 'Bisher ausgegeben'])
    it(`"${label}" over 900 becomes the sum of the rows`, () => {
      const { view, faults, mended } = check(COSTS, { type: 'stat', id: 'sum', label, value: 900 });
      assert.deepEqual(faults, []);
      assert.deepEqual(mended, [{ path: 'blocks.sum.value', code: 'counted' }]);
      const stat = view?.blocks[1];
      assert.ok(stat?.type === 'stat' && typeof stat.value === 'object');
      assert.deepEqual([stat.value.result, stat.value.unit], [785, 'EUR']);
    });

  it('leaves a number that the label gives to something else', () => {
    const found = check(COSTS, { type: 'stat', id: 'sum', label: 'Spent on food at home', value: '300 EUR' });
    assert.deepEqual([codes(found), found.mended], [[], []]);
  });

  it('marks a typed number that code could have worked out, and changes nothing', () => {
    const found = check(
      { type: 'stat', id: 'budget', label: 'Budget', value: 1200, unit: 'EUR' },
      { type: 'stat', id: 'left', label: 'Still there', value: 415, unit: 'EUR' },
      { type: 'stat', id: 'own', label: 'Rent', value: 700, unit: 'EUR' },
      { ...COSTS, total: ['cost'] },
      text('That makes 785 EUR.'),
    );
    assert.deepEqual([codes(found), found.mended], [[], []]);
    assert.deepEqual(found.typed, ['blocks.left.value', 'blocks.said.text']);
  });
});

describe('view.agree: the unit of a number that code works out', () => {
  const stat = (value: object, more: object = {}): object => ({
    type: 'stat',
    id: 's',
    label: 'X',
    value,
    ...more,
  });
  const of = { block: 'costs', field: 'cost' };
  for (const [name, block] of [
    ['a sum in USD over EUR', stat({ rule: 'sum', of, unit: 'USD' })],
    ['a sum in nights over EUR', stat({ rule: 'sum', of, unit: 'nights' })],
    ['a stat in USD over EUR', stat({ rule: 'sum', of }, { unit: 'USD' })],
    ['the dearest in USD', stat({ rule: 'max', of, unit: '$' })],
    ['what is left in USD', stat({ rule: 'left', a: '1000 EUR', b: { rule: 'sum', of }, unit: 'USD' })],
  ] as const)
    it(`${name} is sent back`, () => {
      const found = check(COSTS, block);
      assert.deepEqual(codes(found), ['other_unit']);
      assert.match(found.faults[0]?.says ?? '', /EUR/);
    });

  for (const unit of ['EUR', '€', 'euros', 'EUR so far', 'EUR a month'])
    it(`"${unit}" is the unit of the rows`, () => {
      assert.deepEqual(codes(check(COSTS, stat({ rule: 'sum', of, unit }))), []);
    });

  it('may be named where the rows name none', () => {
    const rows = [{ title: 'A', cells: { n: 3 } }];
    const found = check({ type: 'list', id: 'l', rows }, stat({ rule: 'sum', of: 'l.n', unit: 'loaves' }));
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
