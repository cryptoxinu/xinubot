import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from '../../src/documents/parse.ts';
import type { QueryResult, SheetQuery } from '../../src/documents/types.ts';
import { TODAY, csv, refuses, tagOf } from './support/books.ts';

/** What the reader's process answers about a table of one file beside one of a second file. */
async function both(first: Buffer, second: Buffer, query: SheetQuery): Promise<QueryResult> {
  const files = {
    input: { name: 'items.csv', tag: tagOf(first) },
    other: { name: 'prices.csv', tag: tagOf(second) },
  };
  const { answer } = await parse(
    { files, today: TODAY, ask: { op: 'query', query }, withEntries: false },
    (name) => (name === 'other' ? second : first),
  );
  return answer as unknown as QueryResult;
}
const hasChanged = (work: Promise<unknown>): Promise<void> =>
  refuses(work, /has changed since its first part.*Begin again without after/, 'conflict');
const sheet = (head: string, rows: readonly string[]): Buffer => csv(`${[head, ...rows].join('\n')}\n`);

test('query.second: a lookup is not read on once the second file has changed, and begins anew', async () => {
  const items = sheet('Item;Shelf', ['Tea;a', 'Bread;b', 'Milk;c']);
  const old = sheet('Item;Price', ['Tea;1', 'Bread;2', 'Milk;3']);
  // Only the first two change places in the order.
  const now = sheet('Item;Price', ['Tea;2', 'Bread;1', 'Milk;3']);
  const query: SheetQuery = {
    ...{ table: 'Sheet1!A1:B4', columns: ['Item'], sort: [{ field: 'Price', dir: 'asc' }], limit: 1 },
    lookup: { source: { path: 'prices.csv' }, table: 'Sheet1!A1:B4', on: ['Item', 'Item'], take: ['Price'] },
  };
  const page = await both(items, old, query);
  assert.deepEqual(page.rows, [['Tea']]);
  const after = page.next ?? assert.fail('it goes on');
  assert.deepEqual((await both(items, old, { ...query, after })).rows, [['Bread']]);
  await hasChanged(both(items, now, { ...query, after }));
  await hasChanged(both(sheet('Item;Shelf', ['Tea;a', 'Bread;b', 'Milk;d']), old, { ...query, after }));

  const read = [];
  for (let next: string | undefined, n = 0; n === 0 || next !== undefined; n++) {
    const r = await both(items, now, { ...query, ...(next === undefined ? {} : { after: next }) });
    read.push(...r.rows.flat());
    next = r.next;
  }
  assert.deepEqual(read, ['Bread', 'Tea', 'Milk']);
});

test('query.second: the list of what was left out is not read on either once the second file has changed', async () => {
  const names = Array.from({ length: 100 }, (_, i) => `k${i}`);
  const items = sheet(
    'Item;Shelf',
    names.map((k) => `${k};a`),
  );
  const prices = (first: string): Buffer =>
    sheet(
      'Item;Price',
      names.map((k, i) => `${k};${i === 0 ? first : i < 75 ? i : 'n/a'}`),
    );
  const query: SheetQuery = {
    table: 'Sheet1!A1:B101',
    lookup: {
      source: { path: 'prices.csv' },
      table: 'Sheet1!A1:B101',
      on: ['Item', 'Item'],
      take: ['Price'],
    },
    measures: [{ fn: 'sum', column: 'Price', as: 'sum' }],
  };
  const { leftOut } = await both(items, prices('7'), query);
  const after = leftOut.next ?? assert.fail(`the list goes on: ${JSON.stringify(leftOut)}`);
  const rest = await both(items, prices('7'), { ...query, after });
  assert.equal(leftOut.first.length + rest.leftOut.first.length, leftOut.count);
  await hasChanged(both(items, prices('8'), { ...query, after }));
});
