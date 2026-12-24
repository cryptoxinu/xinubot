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
