import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, View } from '@xinu/proto';
import { allFresh, changed, difference, standsOut } from '../../src/views/change.ts';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { DRAWN } from '../../src/views/compose.ts';
import { Report } from '../../src/views/report.ts';
import { broken } from './broken.ts';
import { MADE, madeView } from './made.ts';
import { context, fixtures, viewOf } from './support.ts';

/** The view as it would be stored. */
function stored(raw: unknown): View {
  const { whole } = checkView(raw, context({ last: true, drawn: DRAWN }));
  assert.ok(whole);
  return whole;
}
const again = (view: View, raw: unknown = view): ViewCheck =>
  checkView(raw, context({ id: view.id, rev: view.rev + 1, out: standsOut(view), drawn: DRAWN }));

test('view.change: a stored view that is checked again is the same view', () => {
  const seeds = Array.from({ length: MADE }, (_, i) => i);
  const all: [string, unknown][] = [
    ...fixtures.map((f): [string, unknown] => [f.file, f.view]),
    ...seeds.map((seed): [string, unknown] => {
      const { name, ...sent } = madeView(seed);
      return [`${name} ${seed}`, sent];
    }),
    // What was mended and cut on its way in, too.
    ...seeds.map((seed): [string, unknown] => [`broken ${seed}`, broken(seed)]),
  ];
  for (const [name, raw] of all) {
    const before = stored(raw);
    const { whole, faults } = again(before);
    assert.deepEqual(faults, [], name);
    assert.deepEqual({ ...whole, rev: before.rev }, before, name);
  }
});

const BASE = (): View =>
  stored(
    viewOf(
      [
        { type: 'stat', id: 'sum', label: 'Spent', unit: 'EUR', value: { rule: 'sum', of: 'shops.cost' } },
        {
          ...{ type: 'list', id: 'shops', title: 'By shop', unit: 'EUR' },
          rows: [
            { id: 'a', title: 'Bakery', end: 11, cells: { cost: 11 } },
            { id: 'b', title: 'Market', end: 30, cells: { cost: 30 } },
          ],
        },
        { type: 'text', id: 'why', text: 'The market was the dear one.' },
        { type: 'section', id: 'box', title: 'More', blocks: ['tip'] },
        { type: 'text', id: 'tip', text: 'Go on a Tuesday.' },
      ],
      { lead: 'sum', actions: [{ id: 'more', label: 'Show me why', does: { ask: 'Why so much?' } }] },
    ),
  );
const ids = (v: View | undefined): string[] => v?.blocks.map((b) => b.id) ?? [];

function change(base: View, ops: Json): { view: View; blocks: string[]; line: string } {
  const report = new Report();
  const now = changed(base, ops, report);
  assert.deepEqual(report.faults, []);
  const { whole: view, faults } = again(base, now?.view);
  assert.deepEqual(faults, []);
  assert.ok(view);
  return { view, ...difference(base, view) };
}

test('view.change: each operation does its one thing, and code counts again', () => {
  const base = BASE();
  const row = (id: string, title: string, cost: number): Json => ({ id, title, end: cost, cells: { cost } });

  const set = change(base, [{ op: 'set', block: { id: 'shops', rows: [row('a', 'Bakery', 12)] } }]);
  assert.deepEqual(set.blocks.sort(), ['shops', 'sum']);
  const stat = set.view.blocks[0];
  assert.ok(stat?.type === 'stat' && typeof stat.value === 'object');
  assert.equal(stat.value.result, 12);
  assert.equal(set.line, 'Changed: “Spent”, “By shop”.');
  assert.equal(set.view.blocks[1]?.type === 'list' && set.view.blocks[1].title, 'By shop');

  const put = change(base, [
    { op: 'put_after', after: 'tip', block: { type: 'text', id: 'tip2', text: 'Or a Wednesday.' } },
    { op: 'put_after', after: null, block: { type: 'text', id: 'top', text: 'For March.' } },
  ]);
  assert.deepEqual(ids(put.view), ['top', 'sum', 'shops', 'why', 'box', 'tip', 'tip2']);
  const box = put.view.blocks.find((b) => b.id === 'box');
  assert.deepEqual(box?.type === 'section' && box.blocks, ['tip', 'tip2']);

  const gone = change(base, [{ op: 'remove', id: 'tip' }]);
  assert.deepEqual(ids(gone.view), ['sum', 'shops', 'why'], 'a layout that is empty goes with it');

  const head = change(base, [
    { title: 'March' },
    { lead: 'shops' },
    { op: 'action', action: { id: 'more', label: 'Tell me why' } },
  ]);
  assert.deepEqual(
    [head.view.title, head.view.lead, head.view.actions?.[0]?.label, head.view.actions?.[0]?.does.ask],
    ['March', 'shops', 'Tell me why', 'Why so much?'],
  );
  assert.deepEqual(head.blocks, []);
  assert.equal(head.line, 'Changed: the title, what leads, what you can do.');
});

test('view.change: the short ways of a weak model mean the same', () => {
  const base = BASE();
  const text = { type: 'text', id: 'why', text: 'Both were dear.' };
  const want = change(base, [{ op: 'set', block: text }]).view;
  for (const ops of [
    { op: 'set', block: text },
    [{ set: text }],
    [{ op: 'set', ...text }],
    [{ op: 'set', id: 'why', text: text.text }],
    [{ op: 'set', block: { id: 'why', text: text.text } }],
  ] as Json[])
    assert.deepEqual(change(base, ops).view, want, JSON.stringify(ops));
  assert.deepEqual(ids(change(base, [{ remove: 'why' }]).view), ['sum', 'shops', 'box', 'tip']);
  // One that is new stands at the end, one that is there and is put moves.
  assert.deepEqual(ids(change(base, [{ set: { type: 'text', text: 'New.' } }]).view).at(-1), 'text1');
  const moved = change(base, [{ op: 'put_after', after: 'sum', block: text }]).view;
  assert.deepEqual(ids(moved), ['sum', 'why', 'shops', 'box', 'tip']);
  // A section that comes with its blocks inside it brings them, not twice.
  const box = {
    type: 'section',
    id: 'box',
    title: 'More',
    blocks: [{ type: 'text', id: 'tip', text: 'Go.' }],
  };
  assert.deepEqual(ids(change(base, [{ set: box }]).view), ['sum', 'shops', 'why', 'box', 'tip']);
});

test('view.change: what an operation has wrong is said, with what there is', () => {
  const base = BASE();
  const says = (ops: Json): string => {
    const report = new Report();
    assert.equal(changed(base, ops, report), undefined);
    return report.faults.map((f) => `${f.path} ${f.code}: ${f.says}`).join('\n');
  };
  assert.match(says([{ op: 'remove', id: 'shop' }]), /^ops\[0\] no_such_block: .*did you mean shops\?$/);
  assert.match(
    says([{ op: 'set', block: { id: 'nowhere', text: 'x' } }]),
    /it has sum, shops, why, box, tip/,
  );
  assert.match(says([{ title: 'a' }, { op: 'paint' }]), /^ops\[1\] unknown_field: .*set, row, put_after/);
  assert.match(says([]), /1 to 60/);
  assert.match(says([{ op: 'put_after', after: 'why', block: { text: 'x' } }]), /its `id` and its `type`/);
});

test('view.change: play money stays play money, and a part that was left out stays until it is set', () => {
  const paper = stored(viewOf([{ type: 'text', text: 'A plan.' }], { title: 'Paper portfolio' }));
  assert.equal(paper.fixed?.[0]?.kind, 'paper');
  assert.equal(change(paper, [{ title: 'My shares' }]).view.fixed?.[0]?.kind, 'paper');

  const bad = { type: 'stat', id: 'n', label: 'Spent', value: { rule: 'sum', of: 'nowhere.cost' } };
  const half = stored(viewOf([{ type: 'text', text: 'What you spent.' }, bad], { lead: 'text' }));
  assert.equal(half.blocks[1]?.type, 'left_out');
  assert.equal(change(half, [{ title: 'Spending' }]).view.blocks[1]?.type, 'left_out');
  const fixed = change(half, [{ set: { type: 'stat', id: 'n', label: 'Spent', value: 12, unit: 'EUR' } }]);
  assert.equal(fixed.view.blocks[1]?.type, 'stat');
});

test('view.change: one row by its id, and code counts again', () => {
  const base = BASE();
  const rowsOf = (v: View): unknown[] => {
    const b = v.blocks.find((x) => x.id === 'shops');
    return b?.type === 'list' ? b.rows.map((r) => [r.id, r.title, r.end, r.cells?.['cost'], r.done]) : [];
  };
  const market = ['b', 'Market', 30, 30, undefined];
  const one = change(base, [{ op: 'row', block: 'shops', row: { id: 'a', done: true } }]);
  assert.deepEqual(rowsOf(one.view), [['a', 'Bakery', 11, 11, true], market]);
  // The figure at the end of the row and the cell that is counted are one figure.
  for (const row of [{ end: 12 }, { cells: { cost: 12 } }, { end: 12, cells: { cost: 12 } }] as Json[]) {
    const sent = { op: 'row', block: 'shops', row: { id: 'a', ...(row as object) } } as Json;
    const now = change(base, [sent]);
    assert.deepEqual(rowsOf(now.view), [['a', 'Bakery', 12, 12, undefined], market], JSON.stringify(row));
    const [sum] = now.view.blocks;
    assert.equal(sum?.type === 'stat' && typeof sum.value === 'object' && sum.value.result, 42);
  }
  // The short ways of a weak model.
  for (const op of [
    { op: 'row', block: 'shops', id: 'a', done: true },
    { row: { id: 'a', done: true }, block: 'shops' },
    { op: 'row', id: 'a', done: true },
    { op: 'row', block: 'shops', row: { title: 'bakery', done: true } },
    { op: 'set', block: 'shops', row: { id: 'a', done: true } },
  ] as Json[])
    assert.deepEqual(rowsOf(change(base, [op]).view), rowsOf(one.view), JSON.stringify(op));

  const more = { id: 'c', title: 'Kiosk', end: 4, cells: { cost: 4 } };
  assert.deepEqual(rowsOf(change(base, [{ op: 'row', block: 'shops', row: more }]).view).at(-1), [
    ...['c', 'Kiosk', 4, 4],
    undefined,
  ]);
  const left = change(base, [{ op: 'remove', block: 'shops', row: 'a' }]).view;
  assert.deepEqual(rowsOf(left), [market]);
  assert.deepEqual(ids(left), ids(base));
});

test('view.change: a price that is the number of people by chance changes alone', () => {
  const base = stored(
    viewOf([
      { type: 'stat', id: 'sum', label: 'Guests', value: { rule: 'sum', of: 'tours.people' } },
      {
        ...{ type: 'list', id: 'tours', title: 'Tours', unit: 'EUR' },
        rows: [
          { id: 'a', title: 'Harbour', end: 2, cells: { people: 2 } },
          { id: 'b', title: 'Old town', end: 30, cells: { people: 4 } },
          { id: 'c', title: 'Castle', cells: { people: 1 } },
        ],
      },
    ]),
  );
  const after = (row: object): unknown[] => {
    const { view } = change(base, [{ op: 'row', block: 'tours', row: { id: 'a', ...row } }] as Json);
    const [sum, tours] = view.blocks;
    assert.ok(sum?.type === 'stat' && typeof sum.value === 'object' && tours?.type === 'list');
    return [tours.rows[0]?.end, tours.rows[0]?.cells?.['people'], sum.value.result];
  };
  assert.deepEqual(after({ end: 3 }), [3, 2, 7]);
  assert.deepEqual(after({ cells: { people: 5 } }), [2, 5, 10]);
});

test('view.change: the dots of a calendar go with the events that they were drawn from', () => {
  const visit = { at: '2027-03-17T10:00', title: 'Visit' };
  const month = { type: 'calendar', kind: 'month', from: '2027-03-01', to: '2027-03-31' };
  const base = stored(
    viewOf([
      { ...month, id: 'cal', title: 'March', events: [visit] },
      { ...month, id: 'own', title: 'Marked', marks: ['2027-03-05'] },
    ]),
  );
  const marks = (block: object): unknown[] =>
    change(base, [{ op: 'set', block }] as Json).view.blocks.map((b) => b.type === 'calendar' && b.marks);
  assert.deepEqual(marks({ id: 'cal', title: 'Spring' }), [['2027-03-17'], ['2027-03-05']]);
  assert.deepEqual(marks({ id: 'cal', events: [] }), [undefined, ['2027-03-05']]);
  assert.deepEqual(marks({ id: 'cal', events: [{ ...visit, at: '2027-03-19' }] })[0], ['2027-03-19']);
  // No event has drawn this one.
  assert.deepEqual(marks({ id: 'own', events: [] })[1], ['2027-03-05']);
});

test('view.change: a row of a table by its id or its name, with cells beside it', () => {
  const base = stored(
    viewOf([
      {
        ...{ type: 'table', id: 'pumps' },
        columns: [
          { key: 'name', title: 'Name' },
          { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
        ],
        rows: [{ id: 'x1', cells: { name: 'Alto', price: 900 } }, { cells: { name: 'Brio', price: 700 } }],
      },
    ]),
  );
  const prices = (ops: Json): unknown[] => {
    const [b] = change(base, ops).view.blocks;
    return b?.type === 'table' ? b.rows.map((r) => r.cells['price']) : [];
  };
  assert.deepEqual(
    prices([{ op: 'row', block: 'pumps', row: { id: 'x1', cells: { price: 850 } } }]),
    [850, 700],
  );
  assert.deepEqual(prices([{ op: 'row', block: 'pumps', row: { id: 'Brio', price: 650 } }]), [900, 650]);
  assert.deepEqual(prices([{ op: 'row', block: 'pumps', row: { name: 'Brio', price: 650 } }]), [900, 650]);
});

test('view.change: a row that is not there is no silent new one', () => {
  const base = BASE();
  for (const [op, says] of [
    [{ op: 'row', block: 'shops', row: { id: 'q', done: true } }, /no row "q".* a \(Bakery\), b \(Market\)/],
    [{ op: 'row', block: 'shop', row: { id: 'a' } }, /did you mean shops/],
    [{ op: 'row', block: 'why', row: { id: 'a' } }, /has no rows/],
    [{ op: 'remove', block: 'shops', row: 'q' }, /no row "q"/],
    [{ op: 'row', id: 'q', done: true }, /`block`/],
  ] as const) {
    const report = new Report();
    assert.equal(changed(base, [op], report), undefined);
    assert.match(report.faults[0]?.says ?? '', says);
  }
});

test('view.change: a view is only as new as what was sent anew', () => {
  const base = BASE();
  const fresh = (ops: Json): boolean => {
    const now = changed(base, ops, new Report());
    const { whole } = again(base, now?.view);
    assert.ok(whole && now);
    return allFresh(base, whole, now.parts);
  };
  const rows = [{ id: 'a', title: 'Bakery', end: 12, cells: { cost: 12 } }];
  assert.equal(fresh([{ op: 'set', block: { id: 'shops', rows } }]), true);
  assert.equal(fresh([{ op: 'row', block: 'shops', row: rows[0] ?? null }]), false, 'one row of two');
  assert.equal(fresh([{ op: 'set', block: { id: 'shops', title: 'Shops' } }]), false, 'only its heading');
});
