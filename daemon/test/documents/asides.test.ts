import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Content, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, tablesIn } from './support/books.ts';

/** A list in which each item has a formula, so a formula stands in every fourth cell. */
const HEAD: Content[] = ['Item', 'Qty', 'Price', 'Total'];
const item = (row: number, name: string, qty: number, price: number): Content[] => [
  ...[name, qty, price],
  { f: `B${row}*C${row}`, v: qty * price },
];
/** How many records there are, and what is told with it. */
async function counted(rows: Content[][]): Promise<{ n: string | null; notes: string }> {
  const bytes = oneSheet(rows);
  const [t] = await tablesIn(bytes);
  const r = await ask(bytes, { table: t?.id ?? '', measures: [{ fn: 'count', as: 'n' }] });
  const [[n] = []] = r.rows;
  return {
    n: typeof n === 'object' && n !== null && 'n' in n ? n.n : null,
    notes: r.notes.join('\n'),
  };
}

test('asides.heading: a heading is none of the items, whatever formula another row has', async () => {
  const { n, notes } = await counted([
    HEAD,
    ...[item(2, 'Rope', 3, 17), item(3, 'Lamp', 8, 41), item(4, 'Tent', 2, 230)],
    ...[item(5, 'Stove', 5, 73), item(6, 'Mat', 11, 29), item(7, 'Mug', 19, 7)],
    ['For the boat'],
    ['For the winter'],
    ...[item(10, 'Sail', 1, 910), item(11, 'Oar', 4, 57), item(12, 'Sledge', 6, 83)],
  ]);
  assert.match(notes, /2 rows can be headings over parts of the rows .*A8:D8, A9:D9/);
  assert.equal(n, '9');
});

test('asides.heading: a row whose only cell is a formula with a text is a record', async () => {
  const { n, notes } = await counted([
    HEAD,
    ...[item(2, 'Rope', 3, 17), item(3, 'Lamp', 8, 41)],
    [{ f: 'UPPER("tent")', v: 'TENT' }],
    ...[item(5, 'Stove', 5, 73), item(6, 'Mat', 11, 29), item(7, 'Mug', 19, 7)],
  ]);
  assert.doesNotMatch(notes, /heading/);
  assert.equal(n, '6');
});
