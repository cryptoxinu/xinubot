import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Proof } from '../../../src/connections/files/types.ts';
import { type SheetMade, makeBook } from '../../fixtures/workbooks/book.ts';
import type { AtWork } from '../../support/engine-start.ts';
import type { Stored } from '../../support/fake-cloud.ts';
import { FakeExcel, type FakeWorkbook } from '../../support/fake-excel.ts';
import { type OnlineLab, onlineTools } from './online.ts';

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const EURO = '#,##0.00 [$€]';
const ISO = 'yyyy-mm-dd';
/** Orders as a table that the workbook names, with a formula in its last column and a sum on another sheet. */
export const STOCK: SheetMade[] = [
  {
    name: 'Data',
    rows: [
      ['Order', 'Day', 'Pieces', 'Price', 'Amount'],
      ['A-1', { v: 46083, z: ISO }, 3, { v: 2.5, z: EURO }, { f: 'C2*D2', v: 7.5, z: EURO }],
      ['A-2', { v: 46090, z: ISO }, 10, { v: 0.1, z: EURO }, { f: 'C3*D3', v: 1, z: EURO }],
      ['A-3', { v: 46113, z: ISO }, 4, { v: 12, z: EURO }, { f: 'C4*D4', v: 48, z: EURO }],
    ],
    tables: [{ name: 'Orders', ref: 'A1:E4' }],
  },
];

/** A remark behind the last record of the archive, as a drive writes one. */
export const remarked = (f: Stored): void => {
  const [own, remark] = [Buffer.from(f.body), Buffer.from('a mark of the service')];
  own.writeUInt16LE(remark.length, own.length - 2);
  f.body = Buffer.concat([own, remark]);
};

export interface ExcelLab extends OnlineLab {
  excel: FakeExcel;
  book: FakeWorkbook;
  file: Stored;
  w: AtWork;
  source: JsonObject;
  cloudAccount: { id: string; space: string };
}
/** A workbook of Sam in the drive of their organisation, by an account where bots may edit. */
export async function excelLab(
  t: TestContext,
  o: { proof?: Proof; sheets?: SheetMade[]; names?: string; others?: Stored['others'] } = {},
): Promise<ExcelLab> {
  const x = await onlineTools(t);
  // A few edits of a workbook ask more often than an account may in one minute.
  x.waits = () => undefined;
  const excel = new FakeExcel(x.one);
  const account = x.account('microsoft', { use: 'read_write' });
  const file = x.one.add({
    ...{ id: 'stock!one', name: 'Stock.xlsx', type: XLSX, others: o.others ?? [] },
    body: makeBook({ sheets: o.sheets ?? STOCK, ...(o.names === undefined ? {} : { names: o.names }) }),
  });
  const cloudAccount = { id: account, space: 'work' };
  const { proof = 'holds' } = o;
  if (proof !== 'none') x.cloud.noteProof(cloudAccount, proof);
  const book = await excel.of(file);
  if (o.names !== undefined) book.names = o.names;
  return Object.assign(x, {
    ...{ excel, file, cloudAccount, book, w: await x.p.atWork({ mode: 'ask' }) },
    source: { fileId: 'stock!one', account },
  });
}
