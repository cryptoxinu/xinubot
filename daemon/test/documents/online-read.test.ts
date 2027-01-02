import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sourceRef } from '../../src/connections/registry.ts';
import { DAY, EURO, type FakeSheet, type Typed, dayNumber } from '../support/fake-sheets.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { makeWord, para, run } from '../fixtures/workbooks/docs.ts';
import { type OnlineLab, onlineTools } from './support/online.ts';

const ORDERS: Typed[][] = [
  ['Order', 'Day', 'Pieces', 'Price', 'Amount'],
  ['A-1', { v: dayNumber('2026-03-02'), as: DAY }, 3, { v: 2.5, as: EURO }, { v: '=C2*D2', as: EURO }],
  ['A-2', { v: dayNumber('2026-03-09'), as: DAY }, 10, { v: 0.1, as: EURO }, { v: '=C3*D3', as: EURO }],
  ['A-3', { v: dayNumber('2026-04-01'), as: DAY }, 4, { v: 12, as: EURO }, { v: '=C4*D4', as: EURO }],
];
function orders(x: OnlineLab, id = 'orders-2026'): FakeSheet {
  const s = x.sheets.add({ id, name: 'Orders 2026' });
  s.page('Data', ORDERS);
  return s;
}
const sum = (column: string, more: JsonObject = {}): JsonObject => ({
  query: { table: 'Data!A1:E4', measures: [{ fn: 'sum', column, as: 'all' }], ...more },
});

test('online.read: a sheet at Google is read in one answer of its service, and its figures are worked out here', async (t) => {
  const x = await onlineTools(t);
  const account = x.account('google');
  orders(x);
  const w = await x.p.atWork();
  const source = { fileId: 'orders-2026', account };
  const c = await x.sheet(w, { op: 'describe', source });
  assert.equal(c.isError, false, words(c));
  const map = said(c) as unknown as {
    file: { kind: string; name: string };
    sheets: { tables: { id: string; columns: { name: string; type: string; unit?: string }[] }[] }[];
  };
  assert.deepEqual([map.file.kind, map.file.name], ['gsheet', 'Orders 2026']);
  const [table] = map.sheets[0]?.tables ?? [];
  assert.equal(table?.id, 'Data!A1:E4');
  assert.deepEqual(
    table.columns.map((k) => [k.name, k.type, k.unit]),
    [
      ['Order', 'text', undefined],
      ['Day', 'date', undefined],
      ['Pieces', 'number', undefined],
      ['Price', 'number', 'EUR'],
      ['Amount', 'number', 'EUR'],
    ],
  );
  assert.deepEqual(x.since('google'), [
    'GET /drive/v3/files/orders-2026',
    'GET /v4/spreadsheets/orders-2026',
  ]);
  assert.equal(c.origin, 'untrusted');
  assert.deepEqual(c.labels, {
    ...{ spaces: ['work'], private: true, untrusted: true },
    privateSources: [sourceRef(account, 'orders-2026')],
  });

  const all = await x.read(w, { op: 'query', source, ...sum('Amount') });
  assert.deepEqual([all['rows'], all['exact']], [[[{ n: '56.5' }]], true]);
  assert.deepEqual([all['account'], all['fileId'], all['path']], [account, 'orders-2026', undefined]);
  const march = await x.read(w, {
    ...{ op: 'query', source },
    ...sum('Pieces', { where: [{ field: 'Day.month', op: 'eq', value: '2026-03' }] }),
  });
  assert.deepEqual(march['rows'], [[{ n: '13' }]]);
});

test('online.read: each kind of cell is what it is at the service', async (t) => {
  const x = await onlineTools(t);
  x.account('google');
  const s = x.sheets.add({ id: 'kinds-of-cells', name: 'Kinds' });
  const page = s.page(
    'Kinds',
    [
      ['Key', 'What'],
      ['zeros', '00123'],
      ['yes', true],
      ['share', { v: 0.25, as: { type: 'PERCENT', pattern: '0%' } }],
      ['no pattern', { v: dayNumber('2026-05-01'), as: { type: 'DATE' } }],
      [
        'moment',
        { v: dayNumber('2026-05-01') + 0.75, as: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' } },
      ],
      // Google counts from December 30, 1899, and Excel has other numbers for the days before March 1900.
      ['old', { v: 16, as: DAY }],
      ['older', { v: -18_260, as: DAY }],
      ['wrong', '=NOSUCH(1)'],
      ['hidden', 7],
    ],
    { protectedRanges: [], merges: [{ sheetId: 0, startRowIndex: 20, endRowIndex: 21 }] },
  );
  page.hidden.add(10);
  const w = await x.p.atWork();
  const got = await x.read(w, {
    ...{ op: 'sample', source: { fileId: 'kinds-of-cells' }, count: 20 },
    table: { sheet: 'Kinds', range: 'A1:B10', headerRows: 1 },
  });
  const cells = (got['rows'] as unknown as { value: JsonObject; status: string }[][]).map((r) => r[1]);
  assert.deepEqual(
    cells.map((c) => c?.value),
    [
      ...['00123', true, { n: '0.25' }, { date: '2026-05-01' }, { datetime: '2026-05-01T18:00:00' }],
      ...[{ date: '1900-01-15' }, { date: '1850-01-01' }, null, { n: '7' }],
    ],
    JSON.stringify(cells),
  );
  assert.equal(cells[7]?.status, 'error');
  const map = JSON.stringify(await x.read(w, { op: 'describe', source: { fileId: 'kinds-of-cells' } }));
  assert.match(map, /"hiddenRows":1/);
  assert.match(map, /"merges":1/);
});

test('online.read: a link is enough, whichever account it belongs to, and two that fit are a question', async (t) => {
  const x = await onlineTools(t);
  const w = await x.p.atWork();
  const source = { fileId: 'https://docs.google.com/spreadsheets/d/orders-2026/edit?usp=sharing#gid=0' };
  refusedWith(
    await x.sheet(w, { op: 'describe', source }),
    'not_found',
    /no account with files.*Connections/,
  );
  const one = x.account('google', { label: 'Sam at home' });
  orders(x);
  assert.equal((await x.read(w, { op: 'describe', source }))['account'], one);
  const two = x.account('google', { label: 'Sam at work' });
  // The same question three times in a row would end the first run.
  const next = await x.p.atWork();
  refusedWith(
    await x.sheet(next, { op: 'describe', source }),
    'invalid_argument',
    /Sam at home.*Sam at work/,
  );
  const named = { ...source, account: 'sam at work' };
  assert.equal((await x.read(next, { op: 'describe', source: named }))['account'], two);
  refusedWith(
    await x.sheet(next, { op: 'describe', source: { ...source, account: 'somebody' } }),
    'not_found',
    /no such account.*Sam at home/,
  );
  refusedWith(
    await x.sheet(next, { op: 'describe', source: { fileId: 'https://example.com/d/orders-2026' } }),
    'invalid_argument',
    /link/,
  );
});

test('online.read: an account of another space is not there', async (t) => {
  const x = await onlineTools(t);
  const other = x.account('google', { space: 'personal' });
  orders(x);
  const w = await x.p.atWork();
  for (const source of [{ fileId: 'orders-2026' }, { fileId: 'orders-2026', account: other }])
    refusedWith(await x.sheet(w, { op: 'describe', source }), 'not_found', /account/);
  assert.deepEqual(x.since('google'), []);
});

test('online.read: where Google Sheets is not switched on, the owner gets the one address where it is', async (t) => {
  const x = await onlineTools(t);
  x.account('google');
  orders(x);
  x.sheets.isOff = true;
  const w = await x.p.atWork();
  const c = await x.sheet(w, { op: 'describe', source: { fileId: 'orders-2026' } });
  refusedWith(c, 'unsupported', /Enable.*console\.cloud\.google\.com.*sheets\.googleapis\.com/);
  assert.equal(c.unsupported?.kind, 'needs_you', 'it is no wish for something that is missing here');
});

test('online.read: an Excel file and a letter at both services, and a text of Google, are read by their bytes', async (t) => {
  const x = await onlineTools(t);
  x.account('google');
  x.account('microsoft');
  const book = oneSheet([
    ['Item', 'Price'],
    ['Tea', 4],
    ['Bread', 6],
  ]);
  const letter = makeWord({ body: para(run('The rent is 900.')) });
  x.drive.add({ id: 'prices-google', name: 'Prices.xlsx', body: book });
  x.one.add({ id: 'prices!one', name: 'Prices.xlsx', body: book });
  x.one.add({ id: 'letter!one', name: 'Letter.docx', body: letter });
  x.drive.add({
    id: 'letter-google',
    name: 'Letter',
    type: 'application/vnd.google-apps.document',
    body: letter,
  });
  const w = await x.p.atWork();
  const table = { table: 'Data!A1:B3', measures: [{ fn: 'sum', column: 'Price', as: 'all' }] };
  for (const fileId of ['prices-google', 'prices!one']) {
    const got = await x.read(w, { op: 'query', source: { fileId }, query: table });
    assert.deepEqual(got['rows'], [[{ n: '10' }]], fileId);
  }
  for (const fileId of ['letter-google', 'letter!one'])
    assert.match(
      words(await x.call(w, 'doc', { op: 'read', source: { fileId }, part: 'text' })),
      /rent is 900/,
    );
  // The other table of a lookup may lie online while the first one lies here.
  const path = await x.placed(w, 'stock.csv', 'Item,Pieces\nTea,3\nBread,5\n');
  const joined = await x.read(w, {
    ...{ op: 'query', source: { path } },
    query: {
      table: 'Sheet1!A1:B3',
      lookup: {
        source: { fileId: 'prices!one' },
        table: 'Data!A1:B3',
        on: ['Item', 'Item'],
        take: ['Price'],
      },
    },
  });
  assert.deepEqual(joined['rows'], [
    ['Tea', { n: '3' }, { n: '4' }],
    ['Bread', { n: '5' }, { n: '6' }],
  ]);
  const link = Buffer.from('https://1drv.ms/x/c/abc/letter').toString('base64url');
  x.one.instead = (path) =>
    path === `/v1.0/shares/u!${link}/driveItem`
      ? { type: 'application/json', body: JSON.stringify({ id: 'letter!one' }) }
      : null;
  const byLink = { op: 'read', source: { fileId: 'https://1drv.ms/x/c/abc/letter' }, part: 'text' };
  assert.match(words(await x.call(w, 'doc', byLink)), /rent is 900/);
});

test('online.read: a file that somebody writes to while it is read is read in no half', async (t) => {
  const x = await onlineTools(t);
  x.account('google');
  const f = x.drive.add({
    id: 'prices-google',
    name: 'Prices.csv',
    type: 'text/csv',
    body: Buffer.from('a,b\n1,2\n'),
  });
  x.drive.beforeBytes = () => x.drive.change(f, 'a,b\n3,4\n');
  const w = await x.p.atWork();
  refusedWith(
    await x.sheet(w, { op: 'describe', source: { fileId: 'prices-google' } }),
    'conflict',
    /changed while it was read/,
  );
});
