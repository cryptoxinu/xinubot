import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { checkView } from '../../src/views/check.ts';
import { DRAWN } from '../../src/views/compose.ts';
import { fallbackOf } from '../../src/views/fallback.ts';
import { says } from '../support/loop-lab.ts';
import { sends, viewLab } from './lab.ts';
import { wordsOn } from './planted.ts';
import { context } from './support.ts';

// As if the apps could not draw these yet, which is so for a kind until its drawing is in.
for (const kind of ['board', 'map', 'tree', 'drawing', 'timer']) (DRAWN as Set<string>).delete(kind);

/** One right block of each kind that no app draws yet, with what the owner must read of it. */
const PARTS: [JsonObject, string[]][] = [
  [
    { type: 'board', id: 'b', title: 'The move', lanes: [{ title: 'To do', tokens: [{ title: 'Boxes' }] }] },
    ['Boxes', 'To do'],
  ],
  [
    { type: 'map', id: 'm', title: 'The way', stops: [{ title: 'Mill Lane', at: '09:00' }] },
    ['Mill Lane', '09:00'],
  ],
  [
    {
      type: 'tree',
      id: 't',
      kind: 'chain',
      nodes: [
        { id: 'a', title: 'Buy' },
        { id: 'b', title: 'Rent' },
      ],
    },
    ['Buy', 'Rent'],
  ],
  [{ type: 'timer', id: 'w', label: 'Dough rests', seconds: 2700 }, ['Dough rests', '45 min']],
];

test('view.not_drawn: a right part that no app draws yet says its words', async (t) => {
  for (const [part, words] of PARTS) {
    const sent = { title: 'A view', blocks: [part] } as unknown as Json;
    const { ok, view, whole, faults } = checkView(sent, context({ drawn: DRAWN }));
    assert.deepEqual([ok, faults], [true, []], JSON.stringify(faults));
    assert.ok(view && whole);
    for (const word of words) assert.ok(wordsOn(view).includes(word), `${word} in ${wordsOn(view)}`);
    assert.ok(!view.blocks.some((b) => b.type === 'left_out'));
    // It is kept as it was sent, for the day on which it can be drawn.
    assert.equal(whole.blocks[0]?.type, part['type']);
    assert.ok(fallbackOf(view).includes(words[0] ?? ''));

    const lab = await viewLab(t, [sends('view', { view: sent }), says('Here.')]);
    await lab.x.ask(lab.thread, 'Show me');
    const result = JSON.stringify(lab.results[0]);
    assert.match(result, /leftOut/);
    assert.match(result, /not drawn, or only as words/);
  }
});

const drawnWords = (part: JsonObject): JsonObject => {
  const { view, faults } = checkView({ title: 'A view', blocks: [part] }, context({ drawn: DRAWN }));
  assert.deepEqual(faults, []);
  return (view?.blocks[0] ?? {}) as unknown as JsonObject;
};

test('view.not_drawn: the words of a part keep what stands behind its names (K90-45)', () => {
  const way = drawnWords({
    ...{ type: 'map', id: 'm', title: 'The way', aside: '3 km' },
    stops: [{ title: 'Mill Lane', at: '09:00', state: 'done' }, { title: 'Harbour' }],
  });
  assert.equal(way['aside'], '3 km');
  assert.deepEqual(way['rows'], [
    { title: 'Mill Lane', detail: '09:00', state: 'done' },
    { title: 'Harbour' },
  ]);

  const steps = drawnWords({
    ...{ type: 'tree', id: 't', kind: 'chain', means: 'The offer runs out on Friday.' },
    nodes: [
      { id: 'a', title: 'Offer', done: true, to: 'b' },
      { id: 'b', title: 'Papers', pick: true },
    ],
  });
  assert.deepEqual(
    [steps['rows'], steps['means']],
    [
      [
        { title: 'Offer', detail: 'leads to Papers', state: 'done' },
        { title: 'Papers', pick: true },
      ],
      'The offer runs out on Friday.',
    ],
  );
  const cup = drawnWords({
    ...{ type: 'tree', id: 'cup', kind: 'cup' },
    nodes: [
      {
        ...{ id: 'semi', round: 'Semi-final', to: 'final' },
        sides: [
          { title: 'Kim', score: 3, won: true },
          { title: 'Tam', score: 1 },
        ],
      },
      { id: 'final', round: 'Final', sides: [{ title: 'Kim' }] },
    ],
  });
  assert.deepEqual(cup['rows'], [
    { title: 'Kim 3, Tam 1', detail: 'Semi-final, Kim won, leads to Final' },
    { title: 'Kim', detail: 'Final' },
  ]);

  const things = drawnWords({
    ...{ type: 'board', id: 'b', title: 'Presents' },
    lanes: [{ title: 'Bought', letter: 'B', tokens: [{ title: 'Book', emoji: '🎁', letters: 'BO' }] }],
  });
  assert.deepEqual(things['rows'], [{ title: 'Book', group: 'Bought' }]);

  // The sentence of a drawing with no names is all that it says.
  const room = { kind: 'room', x: 1, y: 1, w: 98, h: 98 };
  const sofa = { kind: 'seat', x: 10, y: 10, title: 'Sofa' };
  const plan = { type: 'drawing', id: 'd', means: 'The sofa leaves 12 cm.' };
  assert.equal(drawnWords({ ...plan, shapes: [room] })['text'], 'The sofa leaves 12 cm.');
  assert.deepEqual(drawnWords({ ...plan, shapes: [room, sofa] })['rows'], [
    { title: 'Sofa' },
    { title: 'The sofa leaves 12 cm.' },
  ]);
});
