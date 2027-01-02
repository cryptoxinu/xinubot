import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { context, viewOf } from './support.ts';

const check = (blocks: object[], more: object = {}): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks, more))) as Json, context());
const codes = (c: ViewCheck): string[] => c.faults.map((f) => f.code);
const chart = (x: string[], series: object[], more: object = {}): object => ({
  ...{ type: 'chart', id: 'line', kind: 'line', x, series, ...more },
});
const DAYS = ['2027-03-01', '2027-03-08', '2027-03-15'];

describe('view.chart: what a chart may not make of its numbers', () => {
  it('has one unit when it is drawn from rows, too', () => {
    const of = (ends: string[], unit?: string): ViewCheck =>
      check([
        {
          ...{ type: 'chart', id: 'split', kind: 'bars', rows: 'shops', by: 'title', unit },
          series: [{ name: 'Cost', field: 'end' }],
        },
        { type: 'list', id: 'shops', rows: ends.map((end, i) => ({ title: `Shop ${i + 1}`, end })) },
      ]);
    assert.deepEqual(codes(of(['3 EUR', '9 USD'])), ['mixed_units']);
    assert.deepEqual(codes(of(['3 USD', '9 USD'], 'EUR')), ['mixed_units']);
    assert.deepEqual(codes(of(['€3', '9 EUR'], 'EUR')), []);
    assert.deepEqual(codes(of(['1 night', '3 nights'])), []);
  });

  it('has one unit, for one axis cannot carry kilograms and steps', () => {
    const kg = { name: 'Weight', values: [82, 81, 80] };
    const steps = { name: 'Steps', values: [4000, 9000, 12000] };
    const two = check([
      chart(DAYS, [
        { ...kg, unit: 'kg' },
        { ...steps, unit: 'steps' },
      ]),
    ]);
    assert.deepEqual(codes(two), ['mixed_units']);
    assert.match(two.faults[0]?.says ?? '', /a chart of its own/);
    assert.deepEqual(codes(check([chart(DAYS, [kg, steps])])), ['mixed_units']);
    const alike = [
      { ...kg, unit: 'kg' },
      { name: 'Goal', values: [80, 80, 80], quiet: true },
    ];
    assert.deepEqual(codes(check([chart(DAYS, alike, { unit: 'kg' })])), []);
  });

  it('draws dates in their order, each with its own values', () => {
    const series = [{ name: 'EUR', values: [3, 1, 2] }];
    const { view, faults, mended } = check([chart(['2027-03-15', '2027-03-01', '2027-03-08'], series)]);
    assert.deepEqual(faults, []);
    assert.deepEqual(mended, [{ path: 'blocks.line.x', code: 'in_order' }]);
    const [b] = view?.blocks ?? [];
    assert.ok(b?.type === 'chart');
    assert.deepEqual([b.x, b.series[0]?.values], [DAYS, [1, 2, 3]]);
  });

  describe('takes each series by its own labels', () => {
    const points = (...all: [string, number][]): object[] => all.map(([x, y]) => ({ x, y }));
    const [one, two, three] = ['2027-03-11', '2027-03-12', '2027-03-13'];
    const inn = { name: 'Inn', values: points([one, 10], [two, 20]) };
    const lines = (second: object[], more: object = {}): object => ({
      ...{ type: 'chart', id: 'line', kind: 'line', unit: 'EUR', ...more },
      series: [inn, { name: 'Mill', values: second }],
    });
    const drawnOf = (b: object): unknown[] => {
      const { view, faults } = check([b]);
      assert.deepEqual(faults, []);
      const [c] = view?.blocks ?? [];
      return c?.type === 'chart' ? [c.x, ...c.series.map((s) => s.values)] : [];
    };

    it('in whatever order they come', () => {
      const falls = [[one, two], [10, 20], [40, 30]]; // prettier-ignore
      assert.deepEqual(drawnOf(lines(points([one, 40], [two, 30]))), falls);
      assert.deepEqual(drawnOf(lines(points([two, 30], [one, 40]))), falls);
      assert.deepEqual(drawnOf(lines(points([two, 30], [one, 40]), { x: [one, two] })), falls);
    });

    it('and by their places where the axis has names of its own', () => {
      const named = drawnOf(lines(points([one, 40], [two, 30]), { x: ['Thu', 'Fri'] }));
      assert.deepEqual(named, [['Thu', 'Fri'], [10, 20], [40, 30]]); // prettier-ignore
    });

    it('and sends back what has other labels', () => {
      for (const second of [points([two, 30], [three, 40]), points([one, 30], [one, 40])]) {
        const found = check([lines(second)]);
        assert.deepEqual(codes(found), ['uneven']);
        assert.match(found.faults[0]?.says ?? '', /"Mill".*in the order of `x`, and null where it has none/);
      }
      assert.deepEqual(codes(check([lines(points([two, 30], [three, 40]), { x: [one, two] })])), ['uneven']);
    });
  });

  const falls = chart(DAYS, [{ name: 'Price', values: [100, 95, 90] }], { unit: 'EUR' });
  const stat = (change: string): object => ({
    type: 'stat',
    id: 's',
    label: 'Price',
    value: '90 EUR',
    change,
  });
  for (const typed of ['+12%', '+10%', '10 EUR', '-3%'])
    it(`names "${typed}" beside a line that falls from 100 to 90, and draws it`, () => {
      const { faults, look, view } = check([stat(typed), falls]);
      assert.deepEqual(faults, []);
      assert.match(look ?? '', /goes from 100 to 90\. The rule `change`/);
      assert.ok(JSON.stringify(view).includes(JSON.stringify(typed)));
    });
  for (const typed of ['-10%', '−10 EUR', '-5.3%', '+4% on last year'])
    it(`leaves "${typed}" there, as the line says so or it is of something else`, () => {
      assert.deepEqual(codes(check([stat(typed), falls])), []);
    });
});

describe('view.slider: a slider moves something', () => {
  const slider = {
    type: 'slider',
    id: 'extra',
    label: 'Extra a month',
    min: 0,
    max: 500,
    value: 100,
    unit: 'EUR',
  };
  const text = { type: 'text', id: 't', text: 'The loan runs until 2031.' };
  const ask = (said: string): object => ({ actions: [{ id: 'go', label: said, does: { ask: said } }] });

  it('or is sent back with the ways to use it', () => {
    const found = check([text, slider], ask('Explain the loan'));
    assert.deepEqual(codes(found), ['nothing_reads']);
    assert.match(found.faults[0]?.says ?? '', /"rule":"per"/);
  });

  it('a value, a column, a filter, a form or a question', () => {
    const months = {
      type: 'stat',
      id: 'm',
      label: 'Months',
      value: { rule: 'per', a: '3000 EUR', b: 'extra' },
    };
    assert.deepEqual(codes(check([months, slider])), []);
    assert.deepEqual(codes(check([text, slider], ask('What if I add the extra?'))), []);
    const form = { type: 'section', id: 'f', blocks: ['extra', 'b'] };
    const button = { type: 'button', id: 'b', action: 'go' };
    assert.deepEqual(codes(check([text, form, slider, button], ask('Work it out'))), []);
  });
});

describe('view.worked: a value that names nothing', () => {
  const stat = (id: string, value: object): object => ({ type: 'stat', id, label: id, value });
  it('says which part is missing', () => {
    const found = check([stat('a', { rule: 'sum' }), stat('b', { rule: 'left', a: 3 })]);
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [
        ['blocks.a.value.of', 'missing'],
        ['blocks.b.value.b', 'missing'],
      ],
    );
  });

  it('and two that stand on each other are sent back', () => {
    const found = check([
      stat('a', { rule: 'left', a: 'b', b: 1 }),
      stat('b', { rule: 'left', a: 'a', b: 1 }),
      stat('c', { rule: 'left', a: 5, b: 1 }),
    ]);
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [
        ['blocks.a.value', 'going_round'],
        ['blocks.b.value', 'going_round'],
      ],
    );
  });

  it('is written as the block is called', () => {
    const { view, faults, mended } = check([
      stat('Budget', { rule: 'left', a: '10 EUR', b: '4 EUR' }),
      stat('rest', { rule: 'left', a: 'budget', b: '1 EUR' }),
    ]);
    assert.deepEqual(faults, []);
    assert.deepEqual(mended, [{ path: 'blocks.rest.value.a', code: 'named' }]);
    const rest = view?.blocks[1];
    assert.ok(rest?.type === 'stat' && typeof rest.value === 'object');
    assert.equal(rest.value.result, 5);
  });
});
