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

  it('says nothing of a field that is only about the drawing', () => {
    const month = {
      type: 'calendar',
      id: 'c',
      from: '2027-04-01',
      events: [{ at: '2027-04-03', title: 'Fair' }],
    };
    for (const more of [
      { kind: 'month', view: 'month' },
      { kind: 'month', view: 'dayGridMonth', orientation: 'vertical', animated: true, showLegend: false },
    ]) {
      const { view } = again([{ ...month, ...more }]);
      assert.deepEqual(types(view), ['calendar'], JSON.stringify(more));
    }
    // It is the kind where none stands.
    const { view, mended } = again([{ ...month, view: 'month' }]);
    assert.ok(view.blocks[0]?.type === 'calendar' && view.blocks[0].kind === 'month');
    assert.ok(mended.some((m) => m.path.endsWith('.view') && m.code === 'named'));
    // What says something stays: the way to go is no way to draw.
    const { view: way } = again([
      { type: 'list', id: 'l', rows: [{ title: 'To Ferrow', mode: 'by tram', view: 'Of the sea' }] },
    ]);
    assert.match(wordsOn(way), /Mode by tram/);
    assert.match(wordsOn(way), /View Of the sea/);
  });

  it('keeps a warning a warning, whatever its kind is called', () => {
    for (const kind of ['warn', 'Warning!', 'attention', 'critical', 'urgent', 'Warnung', 'alarm'])
      for (const last of [false, true]) {
        const sent = {
          title: 'Wait',
          blocks: [{ type: 'text', id: 't', kind, text: 'The ice is thin.' }],
        };
        const { view, faults } = checkView(sent, context({ last }));
        assert.deepEqual(faults, [], kind);
        const [text] = view?.blocks ?? [];
        assert.ok(text?.type === 'text' && text.kind === 'warning', kind);
      }
    const [plain] = again([{ type: 'text', id: 't', kind: 'tip', text: 'Take a coat.' }]).view.blocks;
    assert.ok(plain?.type === 'text' && plain.kind !== 'warning');
  });

  it('says the words of a block that has two faults of form at once', () => {
    const token = (title: string, detail: string): object => ({ title, detail });
    const { view } = again([
      {
        ...{ type: 'board', id: 'plan', title: 'The move' },
        lanes: [{ title: 'To do', tokens: [token('Boxes', 'Ten large ones'), token('Van', 'From Rolf')] }],
      },
      {
        ...{ type: 'map', id: 'way', title: 'The way' },
        stops: [
          { title: 'Mill Lane', rain: 'yes' },
          { title: 'Harbour', rain: 'no' },
        ],
      },
      {
        ...{ type: 'media', id: 'seen', title: 'Seen' },
        pictures: [
          { caption: 'The kitchen', blob: 5 },
          { caption: 'The hall', blob: 6 },
        ],
      },
    ]);
    const words = wordsOn(view);
    for (const said of ['Boxes', 'Ten large ones', 'Van', 'Mill Lane', 'Harbour', 'The kitchen', 'The hall'])
      assert.ok(words.includes(said), `${said} in ${words}`);
    assert.ok(!types(view).includes('left_out'), types(view).join());
  });

  it('takes a stat with the part that it stands on, and never lets it lead', () => {
    const { view, leftOut } = again(
      [
        {
          type: 'stat',
          id: 'far',
          label: 'Far',
          value: { rule: 'sum', of: 'legs.km' },
          goal: 40,
          unit: 'km',
        },
        { type: 'stat', id: 'rest', label: 'To go', value: { rule: 'left', a: 40, b: 'far' }, unit: 'km' },
        {
          ...{ type: 'chart', id: 'legs', kind: 'bars', x: ['a', 'b'] },
          series: [{ name: 'km', values: [1] }],
        },
        { type: 'text', id: 'why', text: 'Two legs are open.' },
      ],
      { lead: 'far' },
    );
    assert.deepEqual(types(view), ['left_out', 'text']);
    assert.equal(view.lead, 'why');
    assert.deepEqual([...leftOut].sort(), ['far', 'legs', 'rest']);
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

  it('leaves each sentence, a title and a warning as they are, whatever their numbers', () => {
    const { view } = again([
      { type: 'text', id: 't', kind: 'warning', text: 'All 7 pots are full. Water them at six.' },
      { type: 'list', id: 'pots', title: 'Three pots', rows: [{ title: 'Basil' }, { title: 'Mint' }] },
      { type: 'list', id: 'bad', title: 'Four tools', rows: [{ title: 'Spade', soil: 'sandy' }] },
    ]);
    const words = wordsOn(view);
    for (const said of ['All 7 pots are full. Water them at six.', 'Three pots', 'Four tools'])
      assert.ok(words.includes(said), said);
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

  it('says that something did not add up only where something was added (K90-43)', () => {
    const uneven = {
      ...{ type: 'chart', id: 'c', title: 'Steps', kind: 'bar', x: ['Mon', 'Tue'] },
      series: [{ name: 'Steps', values: [1, 2, 3] }],
    };
    const words = { type: 'text', id: 't', text: 'Walk more.' };
    const mixed = { ...{ type: 'stat', id: 's', label: 'Spent' }, value: { rule: 'sum', of: 'shops.end' } };
    const shops = {
      ...{ type: 'list', id: 'shops' },
      rows: [
        { title: 'Bakery', end: '11 EUR' },
        { title: 'Market', end: '30 USD' },
      ],
    };
    const globe = { type: 'hologram', id: 'h', title: 'Globe' };
    const { view, leftOut } = again([uneven, words, globe, mixed, shops]);
    assert.deepEqual([...leftOut].sort(), ['c', 'h', 's']);
    const said = view.blocks.flatMap((b) => (b.type === 'left_out' ? [b.text] : []));
    assert.deepEqual(said, [
      '“Steps” could not be shown here. Ask Ledger for it.',
      '“Globe” could not be shown here. Ask Ledger for it.',
      '“Spent” didn’t add up. Ledger is checking it.',
    ]);
    const { view: table } = again([
      {
        ...{ type: 'table', id: 'costs', total: true, columns: [{ key: 'what' }, { key: 'cost' }] },
        rows: [{ cells: { what: 'Bread', cost: 11 } }, { cells: { what: 'Fish', cost: 30 } }],
      },
    ]);
    assert.doesNotMatch(wordsOn(table), /add up/);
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
