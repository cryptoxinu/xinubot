import assert from 'node:assert/strict';
import { test } from 'node:test';
import { place } from '../../src/documents/fit.ts';
import { staleBeside } from '../../src/documents/stale.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { openBook } from './support/books.ts';

const PRICES = [3.5, 7.25, 1.1, 9.9, 4.2];
/** A quantity in A, a typed product in B, the price in Z, and figures between them that belong to nothing. */
const WIDE = oneSheet([
  Array.from({ length: 26 }, (_, i) => (i === 0 ? 'Quantity' : i === 25 ? 'Price' : `Figure ${i}`)),
  ...PRICES.map((price, row) =>
    Array.from({ length: 26 }, (_, i) => {
      if (i === 0) return row + 2;
      if (i === 1) return Number(((row + 2) * price).toFixed(2));
      return i === 25 ? price : 1000 * i + 7 * row * row + i * row;
    }),
  ),
]);
const priced = async (...rows: number[]) =>
  place(
    await openBook(WIDE),
    rows.map((row) => ({ sheet: 'Data', ref: `Z${row}`, value: { n: '5' } })),
  );

test('stale: a typed product is told also when the price stands in the 26th column', async () => {
  const [line = '', ...more] = staleBeside(await priced(3));
  assert.match(line, /B3 \(21\.75\) is typed and was "Price" times "Quantity"/);
  assert.deepEqual(more, []);
});

test('stale: what belongs together is worked out once for a column, however many of its cells change', async (t) => {
  const placed = await priced(2, 3, 4, 5, 6);
  const column = placed[0]?.table?.column(0) ?? assert.fail('no table');
  const { mock } = t.mock.method(column, 'value');
  assert.equal(staleBeside(placed).length, PRICES.length);
  assert.equal(mock.callCount(), PRICES.length, 'one look at each row');
});
