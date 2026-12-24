import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { placesIn } from '../../src/views/order.ts';
import { context, viewOf } from './support.ts';

const FORWARD = ['forward', (n: number): number[] => Array.from({ length: n }, (_, i) => i)] as const;
const BACK = ['back', (n: number): number[] => FORWARD[1](n).reverse()] as const;

/** The order of the labels, as their places from the first to the last. */
const orderOf = (labels: string[], along = true): number[] | null => {
  const places = placesIn(labels, along);
  return places === null ? null : [...places.keys()].sort((a, b) => (places[a] ?? 0) - (places[b] ?? 0));
};

describe('view.order: which of some labels came first', () => {
  for (const [labels, [name, expected]] of [
    ['Oct Nov Dec', FORWARD],
    ['Dec Nov Oct', BACK],
    ['Dezember November Oktober', BACK],
    ['Jän Feb März Mai', FORWARD],
    ['Nov Dec Jan Feb', FORWARD],
    ['Feb Jan Dec Nov', BACK],
    ['Dec Jan', FORWARD],
    ['Dec Nov', BACK],
    ['Jan Jun', FORWARD],
    ['Mar Apr May Jun Jul Aug Sep Oct Nov Dec Jan Feb Mar', FORWARD],
    ['Sep Nov Jan Mar', FORWARD],
    ['2023 2024 2025', FORWARD],
    ['2025 2024 2023', BACK],
    ['2025/26 2024/25', BACK],
    ['2026/12 2026/11', BACK],
    ['Q3 Q4 Q1 Q2', FORWARD],
    ['Fri Sat Sun Mon', FORWARD],
    ['Mi Di Mo', BACK],
    ['M T W T F S S', FORWARD],
    ['22:00 23:00 0:00 1:00', FORWARD],
    ['2027-03-11 2027-03-10', BACK],
    ['3 2 1', BACK],
  ] as const)
    it(`${labels} is ${name}`, () => {
      const list = labels.split(' ');
      assert.deepEqual(orderOf(list), expected(list.length));
    });

  for (const [labels, [name, expected]] of [
    [['Jan 2027', 'Dec 2026'], BACK],
    [["Dec '26", "Jan '27", "Feb '27"], FORWARD],
    [['1 Mar', '8 Mar', '15 March'], FORWARD],
    [['11. März 2027', '4. März 2027'], BACK],
    [['Mon 8 Mar', 'Tue 9 Mar'], FORWARD],
    [['24.12.', '31.12.', '07.01.'], FORWARD],
    [['KW 51', 'KW 52', 'KW 1'], FORWARD],
    [['Week 3', 'Week 2', 'Week 1'], BACK],
    [['Q1 2027', 'Q4 2026'], BACK],
    [['Run 1', 'Run 2', 'Run 10'], FORWARD],
    [['5 km', '10 km'], FORWARD],
    [['2024', '2025', '2026 (so far)'], FORWARD],
    [['9 am', '12 pm', '3 pm'], FORWARD],
  ] as const)
    it(`${labels.join(', ')} is ${name}`, () => {
      assert.deepEqual(orderOf([...labels]), expected(labels.length));
    });

  for (const labels of [
    ['Jan', 'Dec'],
    ['Oct', 'Jan'],
    ['Jan', 'Jun', 'Feb', 'Nov'],
    ['2025', '2025', '2024'],
    ["Jan '26", "Dec '25"],
    ['Start', 'Now'],
    ['3 days ago', '2 days ago'],
    ['T-3', 'T-2'],
    ['Dec', 'later'],
    ['Flat 3', 'Flat 1', 'Flat 2'],
  ])
    it(`${labels.join(', ')} can stand either way`, () => {
      assert.equal(placesIn(labels, true), null);
    });

  it('takes neither an amount nor a number behind a word for a time where nothing says that it is one', () => {
    for (const labels of [
      ['11.03', '12.04'],
      ['r1', 'r2'],
      ['5', '7'],
    ])
      assert.equal(placesIn(labels, false), null, labels.join());
  });
});

const check = (blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, context());
const since = (of: string): object => ({
  ...{ type: 'stat', id: 'grew', label: 'Since October' },
  value: { rule: 'change', of, as: 'percent' },
});
const chart = (x: string[], kind = 'line'): object => ({
  ...{ type: 'chart', id: 'c', kind, x, unit: 'EUR' },
  series: [{ name: 'Saved', values: [300, 200, 100] }],
});

describe('view.order: a rise is never told as a fall', () => {
  for (const x of [
    ['Dec', 'Nov', 'Oct'],
    ['2026', '2025', '2024'],
    ['Dezember', 'November', 'Oktober'],
  ])
    for (const kind of ['line', 'bars'])
      it(`${x.join(', ')} as ${kind} are drawn from the first to the last, and rise by 200%`, () => {
        const { view, faults, mended } = check([since('c.Saved'), chart(x, kind)]);
        assert.deepEqual(faults, []);
        assert.deepEqual(mended, [{ path: 'blocks.c.x', code: 'in_order' }]);
        const [stat, line] = view?.blocks ?? [];
        assert.ok(stat?.type === 'stat' && typeof stat.value === 'object' && line?.type === 'chart');
        assert.equal(stat.value.result, 200);
        assert.deepEqual([line.x, line.series[0]?.values], [x.toReversed(), [100, 200, 300]]);
      });

  it('says no change where the order cannot be told', () => {
    const x = ['Start', 'Then', 'Now'];
    const { faults, view } = check([since('c.Saved'), chart(x)]);
    assert.deepEqual(
      faults.map((f) => [f.path, f.code]),
      [['blocks.grew.value.of', 'no_dates']],
    );
    assert.equal(view, undefined);
    assert.deepEqual(check([chart(x)]).faults, []);
  });

  it('reads bare years and months in a table', () => {
    const table = (key: string, cells: Json[]): object => ({
      ...{ type: 'table', id: 't', columns: [key, 'cost'].map((k) => ({ key: k, title: k })) },
      rows: cells.map((c, i) => ({ id: `r${i}`, cells: { [key]: c, cost: [300, 200, 100][i] ?? 0 } })),
    });
    for (const [key, cells] of [
      ['year', [2026, 2025, 2024]],
      ['when', ['2026', '2025', '2024']],
      ['month', ['Dec', 'Nov', 'Oct']],
    ] as const) {
      const { view, faults } = check([since('t.cost'), table(key, [...cells])]);
      assert.deepEqual(faults, [], key);
      assert.match(JSON.stringify(view), /"result":200/, key);
    }
  });
});
