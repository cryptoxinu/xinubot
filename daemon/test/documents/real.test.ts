import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ask, describe, refuses, tablesIn } from './support/books.ts';

const real = (name: string): Buffer =>
  readFileSync(join(import.meta.dirname, '../fixtures/workbooks/real', name));

/** Counted and added up with another program (Python, `csv`, `datetime`, `decimal`). */
test('real: the failed banks are counted, sorted and grouped by their days, which stand there as 13-Oct-00', async () => {
  const bytes = real('fdic-failed-banks.csv');
  const [t] = await tablesIn(bytes);
  assert.deepEqual([t?.rows, t?.totals], [579, 'none']);
  const day = t?.columns.find((c) => c.name === 'Closing Date');
  assert.deepEqual([day?.type, day?.years], ['date', '2000-2026']);
  const table = t?.id ?? '';
  const count = [{ fn: 'count' as const, as: 'n' }];
  const since = await ask(bytes, {
    ...{ table, measures: count },
    where: [{ field: 'Closing Date', op: 'gte', value: '2012-01-01' }],
  });
  assert.deepEqual(since.rows, [[{ n: '138' }]]);
  const months = ['2010-01', '2010-02', '2010-03'];
  const spring = await ask(bytes, {
    ...{ table, measures: count, where: [{ field: 'Closing Date.month', op: 'in', value: months }] },
  });
  assert.deepEqual(spring.rows, [[{ n: '41' }]]);
  const first = await ask(bytes, {
    ...{ table, columns: ['Bank Name', 'Closing Date'], limit: 1 },
    sort: [{ field: 'Closing Date', dir: 'asc' }],
  });
  assert.deepEqual(first.rows, [['Bank of Honolulu', { date: '2000-10-13' }]]);
  await refuses(
    ask(bytes, { table, where: [{ field: 'Closing Date', op: 'gte', value: '1-Jan-12' }] }),
    /holds days/,
  );
  // Its letters are those of nearly every old file of the West: said, and no doubt.
  assert.equal(since.exact, true);
  assert.match(since.notes.join(), /Windows-1252, which decides 7 special letters/);
});

test('real: receipts with totals at five levels: those that the numbers prove are left out, the others too with a word', async () => {
  const bytes = real('treasury-receipts-2024-09.csv');
  const [t] = await tablesIn(bytes);
  const table = t?.id ?? '';
  const measures = [{ fn: 'sum' as const, column: 'current_fytd_net_rcpt_amt', as: 's' }];
  // The parts of the income taxes are not in the file, so neither they nor the whole can be proved. The two last rows
  // part the whole in another way.
  const plain = await ask(bytes, { table, measures });
  assert.equal(plain.exact, false);
  assert.match(
    plain.notes.join(),
    /4 rows look like totals of other rows and were left out: A6:F6, A56:F56, A57:F57, A58:F58\. With them, "s" is/,
  );
  const r = await ask(bytes, { table, measures, totals: 'leave_out' });
  // The total of the file, less the income taxes, of which only the total is there.
  assert.deepEqual(r.rows, [[{ n: '2492668656412.36' }]]);
  assert.deepEqual(plain.rows, r.rows);
  assert.match(r.notes.join(), /13 total rows left out/);
  assert.deepEqual([r.exact, r.leftOut.count], [false, 14], 'a cell with the word "null" is no number');
});

test('real: receipts and outlays, each with its own total, add up to both of them', async () => {
  const bytes = real('treasury-summary-2024-09.csv');
  const map = await describe(bytes);
  const [t] = map.sheets[0]?.tables ?? [];
  assert.deepEqual([t?.totals, t?.totalsRef], ['marked', 'A13:F13,A34:F34']);
  const sumOf = async (op: 'lte' | 'gt'): Promise<unknown> => {
    const where = [{ field: 'src_line_nbr', op, value: 12 }];
    const measures = [{ fn: 'sum' as const, column: 'current_fytd_rcpt_outly_amt', as: 's' }];
    return (await ask(bytes, { table: t?.id ?? '', where, measures })).rows[0]?.[0];
  };
  assert.deepEqual(await sumOf('lte'), { n: '4918735644738.25' });
  // With a value below zero that the file writes as '-146737781974.87.
  assert.deepEqual(await sumOf('gt'), { n: '6751551633812.29' });
});
