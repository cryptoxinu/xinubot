import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, View } from '@xinu/proto';
import { changed, difference, standsOut } from '../../src/views/change.ts';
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
  const raw = changed(base, ops, report);
  assert.deepEqual(report.faults, []);
  const { whole: view, faults } = again(base, raw);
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
  assert.match(says([{ title: 'a' }, { op: 'paint' }]), /^ops\[1\] unknown_field: .*set, put_after/);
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
