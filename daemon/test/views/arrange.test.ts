import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import { arranged } from '../../src/views/arrange.ts';
import { derive } from '../../src/views/derive.ts';
import { blockRows } from '../../src/views/rows.ts';
import { controlsOf, stateFrom } from '../../src/views/state.ts';
import { fixture, viewOf } from './support.ts';

const board = viewOf([
  {
    ...{ type: 'board', id: 'week' },
    lanes: [
      { id: 'todo', title: 'To do', tokens: ['Paint', 'Sand', 'Sweep'].map((title) => ({ title })) },
      { id: 'done', title: 'Done', tokens: [{ title: 'Order' }] },
    ],
  },
]);
/** "To do: Paint, Sand" for each lane. */
const lanes = (view: View): string[] =>
  view.blocks.flatMap((b) =>
    b.type === 'board' ? b.lanes.map((l) => `${l.title}: ${l.tokens.map((t) => t.title).join(', ')}`) : [],
  );
const moved = (view: View, order: string[]): View =>
  arranged(view, { [`${view.blocks[0]?.id}:order`]: order });

test('view.blocks: a thing that was dragged stands in its new lane, and what counts it says so', () => {
  assert.deepEqual(lanes(moved(board, [':todo', 'Paint', 'Sweep', ':done', 'Sand', 'Order'])), [
    'To do: Paint, Sweep',
    'Done: Sand, Order',
  ]);
  const { view } = derive(
    viewOf([
      ...board.blocks,
      {
        ...{ type: 'stat', id: 'left' },
        value: { rule: 'count', of: { block: 'week' }, where: { field: 'lane', is: 'To do' } },
      },
    ]),
    { 'week:order': [':todo', 'Paint', ':done', 'Sand', 'Sweep', 'Order'] },
  );
  const [, left] = view.blocks;
  assert.equal(left?.type === 'stat' && (left.value as JsonObject)['result'], 1);
});

test('view.blocks: a board that the bot has changed since loses nothing that is on it', () => {
  // The bot took "Sand" and the lane "Later" away, and the owner had moved things of both.
  const order = [':later', 'Paint', 'Sand', ':done', 'Sweep'];
  assert.deepEqual(lanes(moved(board, order)), ['To do: Paint, Sand', 'Done: Sweep, Order']);
  assert.deepEqual(lanes(moved(board, ['Order', 'Paint'])), ['To do: Order, Sand, Sweep', 'Done: Paint']);
  assert.equal(arranged(board, {}), board);
});

test('view.blocks: two who change places take their names along, and the seats stay', () => {
  const { view } = fixture('05');
  const seats = (v: View): string[] =>
    v.blocks.flatMap((b) =>
      b.type === 'drawing'
        ? b.shapes.flatMap((s) => (s.kind === 'seat' ? [`${s.x},${s.y} ${s.title}${s.pick ? '!' : ''}`] : []))
        : [],
    );
  const now = moved(view, ['kim', 'ilse']);
  // Nobody else was named, so the two share the seats that they had.
  assert.deepEqual(seats(now).slice(0, 3), ['35,28 Kim!', '50,28 Ilse', '65,28 Noor']);
  assert.deepEqual(seats(now).slice(3), seats(view).slice(3));
});

test('view.blocks: the boxes of a family change and its lines do not; who won a match is not moved', () => {
  const tree = (kind: string): View =>
    viewOf([
      {
        ...{ type: 'tree', id: 't', kind },
        nodes: [
          { id: 'kim', title: 'Kim', to: 'ada' },
          { id: 'tam', title: 'Tam', to: 'ada' },
          { id: 'ada', title: 'Ada' },
        ],
      },
    ]);
  const boxes = (v: View): string[] =>
    v.blocks.flatMap((b) => (b.type === 'tree' ? b.nodes.map((n) => `${n.title} to ${n.to}`) : []));
  assert.deepEqual(boxes(moved(tree('family'), ['ada', 'tam', 'kim'])), [
    'Ada to kim',
    'Tam to kim',
    'Kim to undefined',
  ]);
  assert.deepEqual(boxes(moved(tree('cup'), ['ada', 'tam', 'kim'])), boxes(tree('cup')));
});

test('view.blocks: the order of a full board is taken from an app, and a longer one is not', () => {
  const ids = Array.from({ length: 488 }, (_, i) => `t${i}`);
  assert.deepEqual(stateFrom(board, { 'week:order': [`:${'x'.repeat(60)}`, ...ids] }), {
    'week:order': [`:${'x'.repeat(60)}`, ...ids],
  });
  for (const order of [Array.from({ length: 501 }, () => 'a'), ['x'.repeat(62)], [3], 'Paint'])
    assert.deepEqual(stateFrom(board, { 'week:order': order }), {});
});

test('view.blocks: a tap tells the bot what the owner has moved, and a full board does not stop the tap', () => {
  assert.deepEqual(controlsOf(board, { 'week:sort': 'title' }), {});
  assert.deepEqual(controlsOf(board, { 'week:order': [':done', 'Sand'] }), {
    week: [
      { lane: 'To do', holds: ['Paint', 'Sweep'] },
      { lane: 'Done', holds: ['Sand', 'Order'] },
    ],
  });
  const { view } = fixture('05');
  const { room } = controlsOf(view, { 'room:order': ['kim', 'ilse'] });
  assert.ok(Array.isArray(room));
  assert.deepEqual(room.slice(0, 2), [
    { x: 35, y: 28, sits: 'Kim' },
    { x: 50, y: 28, sits: 'Ilse' },
  ]);

  const tokens = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, title: `${i} ${'é'.repeat(70)}` }));
  const full = viewOf([{ type: 'board', id: 'all', lanes: [{ title: 'One', tokens }] }]);
  assert.ok(JSON.stringify(controlsOf(full, { 'all:order': ['t3'] })).length < 6100);
  assert.equal(blockRows(full, full.blocks[0] as never)?.length, 60);
});
