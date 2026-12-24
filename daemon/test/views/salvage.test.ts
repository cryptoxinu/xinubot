import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json, View } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { wordsOn } from './planted.ts';
import { context } from './support.ts';

/** The same view for the second time: nothing is sent back any more. */
function again(blocks: unknown[], more: Record<string, unknown> = {}): ViewCheck & { view: View } {
  const sent = { title: 'A view', blocks, ...more };
  const found = checkView(JSON.parse(JSON.stringify(sent)) as Json, context({ last: true }));
  assert.ok(found.view !== undefined && found.ok);
  return { ...found, view: found.view };
}
const types = (v: View): string[] => v.blocks.map((b) => b.type);

describe('view.salvage: a second fault takes no answer away', () => {
  it('keeps the list and says the field that has no place in the words of its row', () => {
    const { view } = again([
      { type: 'list', id: 'pots', rows: [{ title: 'Basil', detail: 'By the door.', soil: 'sandy' }] },
    ]);
    const [list] = view.blocks;
    assert.ok(list?.type === 'list' && view.lead === 'pots');
    assert.equal(list.rows[0]?.detail, 'By the door. Soil sandy');
  });

  it('gives a table a column for it, and a block a text behind it', () => {
    const { view } = again([
      {
        ...{ type: 'table', id: 'flats', columns: [{ key: 'flat', title: 'Flat' }] },
        rows: [{ cells: { flat: 'Mill Lane' }, noise: 'quiet' }],
      },
      { type: 'stat', id: 'rent', label: 'Rent', value: 900, unit: 'EUR', deposit: 'Two months ahead' },
    ]);
    const [table] = view.blocks;
    assert.ok(table?.type === 'table');
    assert.deepEqual([table.columns.at(-1)?.title, table.rows[0]?.cells['noise']], ['Noise', 'quiet']);
    assert.deepEqual(types(view), ['table', 'stat', 'text']);
    assert.match(wordsOn(view), /Deposit Two months ahead/);
  });

  it('draws a block of an unknown kind as a list of what its rows say', () => {
    const { view } = again([
      {
        ...{ type: 'hologram', id: 'who', title: 'Who comes' },
        entries: [
          { name: 'Mira', brings: 'bread' },
          { name: 'Tom', brings: 'nothing' },
        ],
      },
    ]);
    const [list] = view.blocks;
    assert.ok(list?.type === 'list' && list.title === 'Who comes');
    assert.deepEqual(
      list.rows.map((r) => [r.title, r.detail]),
      [
        ['Mira', 'Brings bread'],
        ['Tom', 'Brings nothing'],
      ],
    );
  });

  it('takes one wrong sentence out of a text and leaves the others', () => {
    const { view } = again([
      { type: 'text', id: 't', text: 'All 7 pots are full. Water them at six.' },
      { type: 'list', id: 'pots', title: 'Pots', rows: [{ title: 'Basil' }, { title: 'Mint' }] },
    ]);
    const [text] = view.blocks;
    assert.ok(text?.type === 'text');
    assert.equal(text.text, 'Water them at six.');
  });

  it('never cuts a warning: a long one stands in parts', () => {
    const one = 'Do not take this with milk, and ask before you take more of it. ';
    const { view } = again([{ type: 'text', id: 'w', kind: 'warning', text: one.repeat(80) }]);
    const parts = view.blocks.map((b) => (b.type === 'text' ? b : assert.fail(b.type)));
    assert.ok(parts.length > 1 && parts.every((b) => b.kind === 'warning'));
    assert.equal(parts.map((b) => b.text).join(' '), one.repeat(80).trim());
  });

  it('widens the scale of a control that starts outside of it', () => {
    const { view } = again([
      { type: 'slider', id: 's', label: 'Saved', min: 0, max: 100, value: 150 },
      { type: 'stat', id: 'left', label: 'Left', value: { rule: 'left', a: 1000, b: 's' } },
    ]);
    const slider = view.blocks.find((b) => b.type === 'slider');
    assert.deepEqual([slider?.max, slider?.value], [150, 150]);
  });

  it('tells an event of another day beside the calendar', () => {
    const { view } = again([
      {
        ...{ type: 'calendar', id: 'c', kind: 'week', from: '2027-03-08', to: '2027-03-14' },
        events: [
          { at: '2027-03-09T10:00', title: 'Dentist' },
          { at: '2027-04-20', title: 'Home' },
        ],
      },
    ]);
    assert.match(wordsOn(view), /Home: 20 April 2027/);
  });

  it('says of figures that they did not add up, and of a form that it could not be shown', () => {
    const uneven = {
      ...{ type: 'chart', id: 'c', title: 'Steps', kind: 'bar', x: ['Mon', 'Tue'] },
      series: [{ name: 'Steps', values: [1, 2, 3] }],
    };
    const words = { type: 'text', id: 't', text: 'Walk more.' };
    const { view, leftOut } = again([uneven, words, { type: 'hologram', id: 'h', title: 'Globe' }]);
    assert.deepEqual([...leftOut].sort(), ['c', 'h']);
    const said = view.blocks.flatMap((b) => (b.type === 'left_out' ? [b.text] : []));
    assert.deepEqual(said, [
      '“Steps” didn’t add up. Ledger is checking it.',
      '“Globe” could not be shown here. Ask Ledger for it.',
    ]);
  });
});

describe('view.salvage: names of another kit', () => {
  const first = (blocks: unknown[], more: Record<string, unknown> = {}): ViewCheck =>
    checkView(JSON.parse(JSON.stringify({ title: 'A view', blocks, ...more })) as Json, context());

  it('takes a name for another only where one free field fits, and notes it', () => {
    const { view, mended, faults } = first([
      { type: 'list', id: 'a', items: [{ name: 'Bread', description: 'Rye', price: 3 }] },
    ]);
    assert.deepEqual(
      faults.map((f) => f.path),
      [],
    );
    const [list] = view?.blocks ?? [];
    assert.ok(list?.type === 'list');
    assert.deepEqual([list.rows[0]?.title, list.rows[0]?.detail, list.rows[0]?.end], ['Bread', 'Rye', 3]);
    assert.ok(mended.filter((m) => m.code === 'named').length >= 3);
  });

  it('gives a calendar without days those of its events', () => {
    const { view } = first([
      { type: 'calendar', id: 'c', kind: 'week', events: [{ at: '2027-03-10T09:00', title: 'Run' }] },
    ]);
    const [c] = view?.blocks ?? [];
    assert.ok(c?.type === 'calendar');
    assert.deepEqual([c.from, c.to], ['2027-03-08', '2027-03-14']);
  });

  it('takes `ask` beside the label for what the action does', () => {
    const { view } = first([{ type: 'text', id: 't', text: 'Done.' }], {
      actions: [{ id: 'more', label: 'Show more', ask: 'Show me more flats.' }],
    });
    assert.deepEqual(view?.actions?.[0]?.does, { ask: 'Show me more flats.' });
  });
});
