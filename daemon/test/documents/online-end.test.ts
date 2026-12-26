import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { LookedUp } from '../../src/engine/types.ts';
import type { SheetMade } from '../fixtures/workbooks/book.ts';
import { refusedWith, words } from '../support/core-tools.ts';
import type { Typed } from '../support/fake-sheets.ts';
import type { OnlineLab } from './support/online.ts';
import { type Lab, ORDERS, PIECES, allowed, done, lab } from './support/orders.ts';
import { type ExcelLab, STOCK, excelLab } from './support/workbooks-online.ts';

// How an edit ended is said by what the file holds: at its end, where empty rows follow, and after a batch of which only
// a part was done, there are several ways to read that.

const table = { sheet: 'Data', range: 'A1:E4', headerRows: 1 };
const gone = (at: string): JsonObject => ({ op: 'structure', kind: 'delete_rows', sheet: 'Data', at });
const append: JsonObject = {
  ...{ op: 'append', table },
  rows: [{ Order: 'B-1', Pieces: { n: '5' }, Price: { n: '1.5' } }],
};
const ALL = ['Order', 'A-1', 'A-2', 'A-3'];
const orders = (x: Lab): unknown[] => x.s.column('A').filter((v) => v !== null);
const inBook = (x: ExcelLab, rows: number): unknown[] =>
  Array.from({ length: rows }, (_, i) => x.book.at(`A${i + 1}`));
const inserts = (x: ExcelLab): number => x.book.done.filter((d) => d === 'POST /insert').length;

/** The service answers with an error, and nothing of it is carried out. */
const refuses = (x: Lab): void => {
  x.sheets.instead = (r, when) =>
    r.method === 'POST' && when === 'before' ? { status: 500, body: '' } : null;
};
const answers = (x: Lab): void => {
  x.sheets.instead = () => null;
};
/** Nobody could say what came of it, so the run is over, and the owner asks again in the same conversation. */
async function nextRun(x: Lab | ExcelLab): Promise<void> {
  await x.w.end();
  x.w = await x.p.atWork({ mode: 'ask', thread: x.w.ctx.run.threadId });
}
/** What the engine hears that asks after a stop. */
async function lookedUp(x: OnlineLab, id: string): Promise<LookedUp | undefined> {
  const tool = (await x.tools.find('sheet', {} as never)) ?? assert.fail('no tool');
  return tool.lookup?.('edit', { id } as never);
}

test('online.end: the last rows of a sheet are gone only when they are, whatever stands above them', async (t) => {
  const x = await lab(t);
  let waited = 0;
  x.waits = (ms) => void (waited += ms);
  const c = await x.edit(x.w, x.source, gone('4'));
  refuses(x);
  refusedWith(await x.answer(x.w, c), 'tool_failed', /nothing was changed/);
  assert.deepEqual([orders(x), x.sent(), waited, x.edits()], [ALL, 1, 185_000, []]);
  answers(x);
  assert.equal((await allowed(x, await x.edit(x.w, x.source, gone('4'))))['state'], 'done');
  assert.deepEqual(orders(x), ALL.slice(0, 3));
});

test('online.end: rows that were added last are taken back only when they are gone, and can be then', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  const more = done(await x.edit(x.w, x.source, append));
  refuses(x);
  refusedWith(await x.undo(x.w, more), 'tool_failed', /nothing was changed/);
  assert.deepEqual(orders(x), [...ALL, 'B-1']);
  answers(x);
  assert.equal(done(await x.undo(x.w, more))['state'], 'done');
  assert.deepEqual(orders(x), ALL);
});

test('online.end: a deletion of the last row that never came puts no row in twice when it is taken back', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  const c = await x.edit(x.w, x.source, gone('4'));
  let isBroken = false;
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST' && when === 'before') isBroken = true;
    return isBroken && when === 'before' ? { status: 500, body: '' } : null;
  };
  const first = await x.unsure(x.answer(x.w, c));
  assert.ok(first === null || first.isError, first === null ? '' : words(first));
  const [row] = x.edits();
  assert.equal(row?.['state'], 'staged');
  answers(x);
  await nextRun(x);
  refusedWith(
    await x.undo(x.w, { editId: String(row['id']) }),
    'conflict',
    /holds what it held before this edit already/,
  );
  assert.deepEqual([orders(x), x.sent()], [ALL, 1]);
  // Whoever asks after a stop between the note of the sending and the sending hears the same.
  assert.equal(await lookedUp(x, String(row['action_id'])), 'not_applied');
  assert.deepEqual(x.edits(), []);
});

test('online.end: after a stop a value in the row of a neighbour is not told as never written', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  x.sheets.instead = (r, when) => {
    if (r.method !== 'POST') return null;
    if (when === 'before') {
      x.s.insert(2, 1);
      return null;
    }
    x.runner.isOpen = false;
    return { status: 502, body: '' };
  };
  const c = await x.unsure(x.edit(x.w, x.source, PIECES));
  assert.ok(c === null || c.isError);
  // What was meant for A-2 stands with A-1.
  assert.deepEqual([x.s.at('A3'), x.s.at('C3'), x.s.at('C4')], ['A-1', 12, 10]);
  x.runner.isOpen = true;
  answers(x);
  assert.equal(await lookedUp(x, String(x.edits()[0]?.['action_id'])), 'unknown');
  assert.equal(x.edits()[0]?.['state'], 'staged', 'and it stays open');
});

/** The orders without a table that the workbook names: the row at the end of one has no way back. */
const PLAIN: SheetMade = { name: 'Data', rows: STOCK[0]?.rows ?? [] };
const summary = (isProtected: boolean): SheetMade[] => [
  PLAIN,
  {
    ...{ name: 'Summary', isProtected },
    rows: [
      ['What', 'Sum'],
      ['Pieces', { f: 'SUM(Data!C2:C4)', v: 17 }],
    ],
  },
];
const sum = (x: ExcelLab): unknown => x.book.at('B2', 'Summary');

test('online.excel: rows do not come back where a sum on a protected sheet could not follow', async (t) => {
  const x = await excelLab(t, { sheets: summary(true) });
  const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
  assert.equal(answer['state'], 'done', JSON.stringify(answer));
  assert.equal(sum(x), '=SUM(Data!C2:C3)');
  refusedWith(await x.undo(x.w, answer), 'needs_app', /Summary!B2 is protected/);
  assert.deepEqual([inBook(x, 4), x.book.batches], [['Order', 'A-1', 'A-2', null], 1]);
});

test('online.excel: an undo without the sum on another sheet is not done, says so, and goes on from there', async (t) => {
  const x = await excelLab(t, { sheets: summary(false) });
  const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
  x.excel.refuses = (_, path) => (path.includes('Summary') ? 403 : null);
  const first = done(await x.undo(x.w, answer));
  assert.equal(first['state'], 'partial', JSON.stringify(first));
  assert.deepEqual(first['notWritten'], ['Summary!B2']);
  assert.deepEqual([inBook(x, 4), sum(x)], [ALL, '=SUM(Data!C2:C3)']);
  x.excel.refuses = () => null;
  const again = done(await x.undo(x.w, answer));
  assert.equal(again['state'], 'done', JSON.stringify(again));
  assert.deepEqual([inBook(x, 5), sum(x), inserts(x)], [[...ALL, null], '=SUM(Data!C2:C4)', 1]);
});

test('online.excel: a half undo among empty rows puts the row in once, however often it is asked for', async (t) => {
  const rows = [...PLAIN.rows, [], [null, null, { f: 'SUM(C2:C4)', v: 17 }]];
  for (const isLost of [false, true]) {
    const x = await excelLab(t, { sheets: [{ ...PLAIN, rows }] });
    const answer = await allowed(x, await x.edit(x.w, x.source, gone('4')));
    assert.equal(x.book.at('C5'), '=SUM(C2:C3)', JSON.stringify(answer));
    x.excel.refuses = (n) => (n === 2 ? 400 : null);
    if (isLost) x.excel.after = () => ({ status: 500, body: '' });
    const first = await x.unsure(x.undo(x.w, answer));
    assert.ok(first === null || first.isError, first === null ? '' : words(first));
    assert.deepEqual([x.book.at('A4'), x.book.at('C6'), inserts(x)], [null, '=SUM(C2:C3)', 1]);
    x.excel.refuses = () => null;
    x.excel.after = () => null;
    await nextRun(x);
    const again = done(await x.undo(x.w, answer));
    assert.equal(again['state'], 'done', JSON.stringify(again));
    assert.deepEqual([inBook(x, 5), x.book.at('C6'), inserts(x)], [[...ALL, null], '=SUM(C2:C4)', 1]);
  }
});

test('online.excel: where nobody can say how much of an undo is there, it does not go on', async (t) => {
  const x = await excelLab(t, { sheets: [PLAIN] });
  const few = { op: 'arrange', table, remove: [{ field: 'Pieces', op: 'lt', value: 5 }] };
  const answer = await allowed(x, await x.edit(x.w, x.source, few));
  assert.deepEqual(inBook(x, 3), ['Order', 'A-2', null], JSON.stringify(answer));
  // Both rows are in, and nothing stands below the last one that would show it.
  x.excel.refuses = (n) => (n === 3 ? 400 : null);
  const first = await x.unsure(x.undo(x.w, answer));
  assert.ok(first === null || first.isError, first === null ? '' : words(first));
  x.excel.refuses = () => null;
  await nextRun(x);
  const before = inserts(x);
  refusedWith(await x.undo(x.w, answer), 'conflict', /how much of these rows is back already/);
  assert.deepEqual([inserts(x), inBook(x, 4)], [before, ['Order', null, 'A-2', null]]);
});

test('online.end: a row that holds only a formula says whether the one above it has gone', async (t) => {
  const rows: Typed[][] = [...ORDERS, [], [null, null, '=SUM(C2:C4)']];
  const x = await lab(t, { rows });
  x.waits = () => undefined;
  // Row 5 is empty, and so it looks as if nothing had happened when it goes.
  const c = await x.edit(x.w, x.source, gone('5'));
  x.sheets.instead = (r, when) =>
    r.method === 'POST' && when === 'after' ? { status: 502, body: '' } : null;
  assert.equal((await allowed(x, c))['state'], 'done');
  assert.deepEqual([x.s.at('C5'), x.sent()], ['=SUM(C2:C4)', 1]);
});
