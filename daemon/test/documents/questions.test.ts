import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { below, said, words } from '../support/core-tools.ts';
import { makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { documentTools } from './support/tools.ts';

/** Asks one question of one file, as a bot does. */
async function asker(t: Parameters<typeof documentTools>[0]) {
  const x = await documentTools(t);
  const w = await x.p.atWork();
  return {
    put: (name: string, bytes: Uint8Array) => x.placed(w, name, bytes),
    ask: (path: string, query: JsonObject) => x.call(w, 'sheet', { op: 'query', source: { path }, query }),
    describe: async (path: string) =>
      said(await x.call(w, 'sheet', { op: 'describe', source: { path } })) as unknown as {
        sheets: {
          tables: { id: string; totals: string; columns: { name: string; type: string; note?: string }[] }[];
        }[];
      },
    page: (path: string, n: number) => x.call(w, 'doc', { op: 'read', source: { path }, part: 'page', n }),
  };
}

test('question K04: receipts by month, with decimal commas, two currencies in one column and a refund', async (t) => {
  const { put, ask } = await asker(t);
  const cents: Record<string, number> = {};
  const lines = ['Tag;Betrag;Laden'];
  for (let i = 0; i < 240; i++) {
    const [month, currency] = [(i % 12) + 1, i % 5 === 0 ? 'USD' : 'EUR'];
    const amount = (i === 17 ? -1 : 1) * (100_000 + ((i * 7_919) % 250_000));
    const key = `2026-${String(month).padStart(2, '0')} ${currency}`;
    cents[key] = (cents[key] ?? 0) + amount;
    const whole = String(Math.trunc(Math.abs(amount) / 100)).replace(/(\d)(?=(\d{3})+$)/g, '$1.');
    const text = `${amount < 0 ? '-' : ''}${whole},${String(Math.abs(amount) % 100).padStart(2, '0')}`;
    lines.push(
      `${String((i % 27) + 1).padStart(2, '0')}.${String(month).padStart(2, '0')}.2026;${text} ${currency === 'EUR' ? '€' : 'USD'};Laden ${i % 7}`,
    );
  }
  await put('receipts.csv', Buffer.from(`\ufeff${lines.join('\r\n')}\r\n`));
  const query = {
    table: 'Sheet1!A1:C241',
    totals: 'keep',
    measures: [{ fn: 'sum', column: 'Betrag', as: 'sum' }],
  };
  // Both together are no amount of anything.
  const mixed = await ask('receipts.csv', { ...query, groupBy: ['Tag.month'] });
  assert.equal(mixed.isError, true);
  assert.match(words(mixed), /EUR.*USD|USD.*EUR/);
  const apart = said(
    await ask('receipts.csv', { ...query, groupBy: ['Tag.month', 'Betrag.unit'], limit: 100 }),
  );
  const got = Object.fromEntries(
    (apart['rows'] as [string, string, { n: string }][]).map(([m, unit, sum]) => [
      `${m} ${unit}`,
      Math.round(Number(sum.n) * 100),
    ]),
  );
  assert.deepEqual([got, apart['exact']], [cents, true]);
});

test('question K14: the March total of one region, beside another table, with hidden rows, a subtotal and numbers kept as text', async (t) => {
  const { put, ask, describe } = await asker(t);
  await put(
    'regions.xlsx',
    oneSheet(
      [
        ['Region', 'Month', 'Sales', null, 'Target', 'Value'],
        ['North', 'March', '1200.10', null, 'North', 5000],
        ['North', 'March', '800.25', null, 'South', 7000],
        ['South', 'March', '75.00'],
        ['North', 'April', '999.00'],
        ['Total', null, '3074.35'],
      ],
      { hiddenRows: [3] },
    ),
  );
  const map = await describe('regions.xlsx');
  const tables = map.sheets[0]?.tables ?? [];
  assert.deepEqual(
    tables.map((q) => [q.id, q.totals]),
    [
      ['Data!A1:C6', 'maybe'],
      ['Data!E1:F3', 'none'],
    ],
  );
  assert.equal(tables[0]?.columns[2]?.note, 'numbers_as_text');
  const query = {
    table: 'Data!A1:C6',
    where: [
      { field: 'Region', op: 'eq', value: 'North' },
      { field: 'Month', op: 'eq', value: 'March' },
    ],
    measures: [{ fn: 'sum', column: 'Sales', as: 'march' }],
  };
  // Whether the last row counts is said and not assumed.
  assert.equal((await ask('regions.xlsx', query)).isError, true);
  const got = said(await ask('regions.xlsx', { ...query, totals: 'leave_out' }));
  assert.deepEqual(
    [got['rows'], got['exact'], got['totalsLeftOut'], got['hiddenRowsIncluded']],
    [[[{ n: '2000.35' }]], true, ['A6:C6'], 1],
  );
  assert.match(JSON.stringify(got['notes']), /text/i);
});

test('question K16: a stored total that is old gives way to the sum of the cells, and the answer says so', async (t) => {
  const { put, ask } = await asker(t);
  const rows = [
    ['Post', 'Budget'],
    ['Rent', 1000],
    ['Food', 450.5],
    ['Trains', 120],
    ['All', { v: 1500, f: 'SUM(B2:B4)' }],
  ];
  await put('budget.xlsx', makeBook({ sheets: [{ name: 'Budget', rows }] }));
  const query = { table: 'Budget!A1:B5', measures: [{ fn: 'sum', column: 'Budget', as: 'all' }] };
  const got = await ask('budget.xlsx', { ...query, totals: 'leave_out' });
  assert.deepEqual(said(got)['rows'], [[{ n: '1570.5' }]]);
  // Whoever takes the row of the total itself hears that it is not what the cells add up to.
  const kept = await ask('budget.xlsx', {
    ...query,
    totals: 'keep',
    where: [{ field: 'Post', op: 'eq', value: 'All' }],
  });
  assert.equal(said(kept)['exact'], false);
  assert.match(words(kept), /differs/);
  assert.doesNotMatch(words(got), /1500\b/);
});

test('question K20: three figures in a table on page 7 of a PDF keep their line, their unit and their page', async (t) => {
  const { put, page } = await asker(t);
  const seventh = [
    ...([
      [50, 800, 'Figure'],
      [250, 800, 'Q3'],
      [350, 800, 'Unit'],
    ] as const),
    ...([
      [50, 780, 'Turnover'],
      [250, 780, '1,204.5'],
      [350, 780, 'kEUR'],
    ] as const),
    ...([
      [50, 760, 'Staff'],
      [250, 760, '37'],
      [350, 760, 'people'],
    ] as const),
    ...([
      [50, 740, 'Margin'],
      [250, 740, '12.4'],
      [350, 740, '%'],
    ] as const),
  ];
  await put(
    'report.pdf',
    makePdf([...Array.from({ length: 6 }, (_, i) => [[50, 800, `Page ${i + 1}`]] as const), seventh]),
  );
  const got = await page('report.pdf', 7);
  assert.deepEqual(below(got).split('\n'), [
    '[page 7] Figure\tQ3\tUnit',
    'Turnover\t1,204.5\tkEUR',
    'Staff\t37\tpeople',
    'Margin\t12.4\t%',
  ]);
});
