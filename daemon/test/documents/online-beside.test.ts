import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Called } from '../../src/tools/types.ts';
import { refusedWith, words } from '../support/core-tools.ts';
import type { Typed } from '../support/fake-sheets.ts';
import { type Lab, ORDERS, PIECES, allowed, done, lab, set } from './support/orders.ts';
import { STOCK, excelLab } from './support/workbooks-online.ts';

const table = { sheet: 'Data', range: 'A1:E4', headerRows: 1 };
const append: JsonObject = {
  ...{ op: 'append', table },
  rows: [{ Order: 'B-1', Pieces: { n: '5' }, Price: { n: '1.5' } }],
};
const structure = (kind: string, at: string): JsonObject => ({ op: 'structure', kind, sheet: 'Data', at });
const orders = (x: Lab): unknown[] => x.s.column('A');

/** The answer to an edit, while which goes out somebody does something, before the service carries it out or after it. */
async function met(
  t: TestContext,
  change: JsonObject,
  o: { rows?: Typed[][]; before?: (x: Lab) => void; after?: (x: Lab) => void } = {},
): Promise<{ x: Lab; answer: JsonObject; told: string }> {
  const x = await lab(t, o.rows === undefined ? {} : { rows: o.rows });
  x.sheets.instead = (r, when) => {
    if (r.method === 'POST') o[when]?.(x);
    return null;
  };
  const c = await x.edit(x.w, x.source, change);
  const answer = c.wait === undefined ? done(c) : await allowed(x, c);
  x.sheets.instead = () => null;
  return { x, answer, told: JSON.stringify(answer) };
}
/** Somebody puts a row in right under the names. */
const rowIn = (x: Lab): void => x.s.insert(2, 1);
const noUndo = async ({ x, answer }: { x: Lab; answer: JsonObject }): Promise<void> =>
  refusedWith(await x.undo(x.w, answer), 'unsupported', /cannot be taken back here/);

test('online.beside: a cell that was emptied in the place of another one is named with what it held', async (t) => {
  const got = await met(t, set(['C3', null]), { before: rowIn });
  assert.deepEqual([got.x.s.at('C3'), got.x.s.at('C4')], [null, 10]);
  assert.equal(got.answer['state'], 'partial', got.told);
  assert.match(got.told, /C3 .*A-1.* held .*3.* and is empty now, which was meant for the row .*A-2/);
  await noUndo(got);
});

test('online.beside: a row with values that went in the place of an empty one is named', async (t) => {
  const got = await met(t, structure('delete_rows', '5'), {
    ...{ rows: [...ORDERS, [null], ['End']], before: rowIn },
  });
  assert.deepEqual(orders(got.x), ['Order', null, 'A-1', 'A-2', null, 'End']);
  assert.equal(got.answer['state'], 'partial', got.told);
  assert.match(JSON.stringify(got.answer['hit']), /4:4 .*A-3.* is gone, though it was to stay/);
  await noUndo(got);
});

test('online.beside: new rows between others than they were meant for are said so, and undo takes them out', async (t) => {
  const { x, answer, told } = await met(t, append, { before: rowIn });
  assert.deepEqual(orders(x), ['Order', null, 'A-1', 'A-2', 'B-1', 'A-3']);
  assert.deepEqual([answer['state'], answer['hit']], ['partial', undefined], told);
  assert.match(
    JSON.stringify(answer['misplaced']),
    /5:5 stand above .*6:6 .*A-3.*, and were to stand below it/,
  );
  assert.match(answer['why'] as string, /No value was lost/);
  assert.equal(done(await x.undo(x.w, answer))['state'], 'done');
  assert.deepEqual(orders(x), ['Order', null, 'A-1', 'A-2', 'A-3']);

  const empty = await met(t, structure('insert_rows', '4'), { before: rowIn });
  assert.deepEqual(orders(empty.x), ['Order', null, 'A-1', null, 'A-2', 'A-3']);
  assert.match(JSON.stringify(empty.answer['misplaced']), /4:4 stand above .*5:5 .*A-2/, empty.told);
});

test('online.beside: what a new row or a longer sum wrote over is named', async (t) => {
  const total: Typed[] = ['Total', null, '=SUM(C2:C4)'];
  const sum = await met(t, append, { rows: [...ORDERS, total], before: rowIn });
  assert.match(JSON.stringify(sum.answer['hit']), /C6 .*A-3.* held .*4/, sum.told);
  await noUndo(sum);
  // Something stands beside the table, so new rows go into the empty cells under it.
  const beside = (text: string): Typed[] => [null, text];
  const under: Typed[] = [null, null, null, null, null];
  const rows = [
    ...ORDERS.slice(0, 3),
    [...(ORDERS[3] ?? []), ...beside('one')],
    [...under, ...beside('two')],
    [...under, ...beside('three')],
  ];
  const over = await met(t, append, { rows, before: rowIn });
  assert.match(JSON.stringify(over.answer['hit']), /A5 .*A-3.* held .*A-3/, over.told);
  await noUndo(over);
});

test('online.beside: a row that went because somebody else had just taken out the one that was to go is named', async (t) => {
  const twice = await met(t, structure('delete_rows', '3'), { before: (x) => x.s.remove(3, 1) });
  assert.deepEqual(orders(twice.x), ['Order', 'A-1']);
  assert.equal(twice.answer['state'], 'partial', twice.told);
  assert.match(JSON.stringify(twice.answer['notKnown']), /4:4 .*A-3.* was to stay and is gone/);
  assert.doesNotMatch(JSON.stringify(twice.answer['notKnown']), /A-2/);
  await noUndo(twice);
  // The row below holds nothing but a formula.
  const sum = await met(t, structure('delete_rows', '4'), {
    ...{ rows: [...ORDERS, [null, null, '=SUM(C2:C4)'], ['End']], before: (x: Lab) => x.s.remove(4, 1) },
  });
  assert.deepEqual(orders(sum.x), ['Order', 'A-1', 'A-2', 'End']);
  assert.equal(sum.answer['state'], 'partial', sum.told);
  assert.match(JSON.stringify(sum.answer['notKnown']), /5:5 was to stay and is gone/);
  await noUndo(sum);
});

test('online.beside: in a workbook a row that went while others were sorted is named', async (t) => {
  const [data] = STOCK;
  const rows = [...(data?.rows ?? []), ['A-4', { v: 46114, z: 'yyyy-mm-dd' }, 6, 2, { f: 'C5*D5', v: 12 }]];
  const x = await excelLab(t, {
    sheets: [{ name: 'Data', rows }],
  });
  const c = await x.edit(x.w, x.source, {
    ...{ op: 'arrange', table: { ...table, range: 'A1:E5' }, sort: [{ field: 'Pieces', dir: 'desc' }] },
    remove: [{ field: 'Order', op: 'eq', value: 'A-2' }],
  });
  x.excel.before = (w) => w.remove(3, 1);
  const answer = await allowed(x, c);
  x.excel.before = () => undefined;
  const told = JSON.stringify(answer);
  assert.deepEqual([x.book.at('A2'), x.book.at('A3'), x.book.at('A4')], ['A-4', 'A-1', null], told);
  assert.equal(answer['state'], 'partial', told);
  assert.match(JSON.stringify(answer['notKnown']), /4:4 .*A-3.* was to stay and is gone/, told);
});

test('online.beside: an order that left a row out names it', async (t) => {
  const sort = { op: 'arrange', table, sort: [{ field: 'Pieces', dir: 'desc' }] };
  const got = await met(t, sort, { before: rowIn });
  assert.deepEqual(orders(got.x), ['Order', 'A-2', 'A-1', null, 'A-3']);
  assert.match(JSON.stringify(got.answer['hit']), /A-3.* was left out when the rows were sorted/, got.told);
  // The same row put in afterwards has done nothing.
  const late = await met(t, sort, { after: rowIn });
  assert.deepEqual(orders(late.x), ['Order', null, 'A-2', 'A-3', 'A-1']);
  assert.equal(late.answer['hit'], undefined, late.told);
});

test('online.beside: where nothing was lost, nothing is said to be', async (t) => {
  const same = ORDERS.map((r, i) => (i === 1 ? r.map((v, k) => (k === 2 ? 12 : v)) : r));
  // The row above holds the very value already, and a row comes in after the edit.
  const right = await met(t, PIECES, { rows: same, after: rowIn });
  assert.deepEqual([right.answer['state'], right.answer['hit']], ['done', undefined], right.told);
  assert.equal(done(await right.x.undo(right.x.w, right.answer))['state'], 'done');
  assert.deepEqual([right.x.s.at('C3'), right.x.s.at('C4')], [12, 10]);
  // It came in before, so the value went where it stood already. The row that it was for has not got it.
  const missed = await met(t, PIECES, { rows: same, before: rowIn });
  assert.deepEqual([missed.answer['state'], missed.answer['hit']], ['partial', undefined], missed.told);
  assert.match(JSON.stringify(missed.answer['notKnown']), /C3 .*A-2.* has not got what was meant/);
  for (const change of [structure('delete_rows', '3'), append, structure('insert_rows', '3')]) {
    const { answer, told } = await met(t, change, { after: rowIn });
    const said = [answer['hit'], answer['misplaced'], answer['notKnown']];
    assert.deepEqual(said, [undefined, undefined, undefined], told);
  }
});

test('online.beside: rows that are still there prove no loss while nobody knows whether the edit has come', async (t) => {
  const x = await lab(t);
  x.waits = () => undefined;
  const c = await x.edit(x.w, x.source, structure('delete_rows', '3'));
  x.sheets.instead = (r, when) => {
    if (r.method !== 'POST' || when !== 'before') return null;
    // It never comes, and somebody types into another row.
    x.s.type('D4', 99);
    return { status: 500, body: '' };
  };
  const answer: Called | null = await x.unsure(x.answer(x.w, c));
  assert.ok(answer === null || answer.isError, answer === null ? '' : words(answer));
  assert.deepEqual([orders(x), x.sent()], [['Order', 'A-1', 'A-2', 'A-3'], 1]);
  assert.equal(x.edits()[0]?.['state'], 'staged', 'it stays open, and Undo is not ended');
});
