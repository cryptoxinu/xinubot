import assert from 'node:assert/strict';
import type { AppendRows } from '../../../src/documents/edits.ts';
import { Package } from '../../../src/documents/package.ts';
import type { OwnersWord } from '../../../src/documents/signed.ts';
import type { CellValue } from '../../../src/documents/types.ts';
import type { Verified } from '../../../src/documents/verify.ts';
import { type Change, type Done, carryOut } from '../../../src/documents/work.ts';
import { TODAY, openBook, tagOf } from './books.ts';

export const n = (digits: string | number): CellValue => ({ n: String(digits) });
export interface Added {
  bytes: Buffer;
  told: { takenOut?: string[]; notes: string[]; notUpdated: string[]; asText: string[]; sends: string[] };
  seen: Verified;
  /** The formula of a cell, or how it shows: `=B5*C5`, `12`, or nothing. */
  at: (sheet: string, ref: string) => Promise<string>;
  part: (name: string) => Promise<string>;
}

export async function partIn(bytes: Buffer, name: string): Promise<string> {
  const p = await Package.open(bytes);
  return Buffer.concat(await Array.fromAsync(p.stream(name))).toString('utf8');
}

/** Adds rows by one step and checks them by the other one, as two processes do it. `spoil`: the writer does more or less than it says. */
export async function added(
  old: Buffer,
  table: AppendRows['table'],
  rows: AppendRows['rows'],
  o: {
    onSigned?: OwnersWord;
    name?: string;
    isUntrusted?: boolean;
    spoil?: (bytes: Buffer, done: Done) => Promise<Buffer>;
  } = {},
): Promise<Added> {
  const { name = 'book.xlsx' } = o;
  const change: Change = {
    ...{ op: 'cells', changes: [{ op: 'append', table, rows }], formulasAsText: o.isUntrusted === true },
    ...(o.onSigned === undefined ? {} : { onSigned: o.onSigned }),
  };
  const given = { name, tag: tagOf(old) };
  const done = await carryOut(
    { files: { input: given }, today: TODAY, work: { is: 'write', change } },
    () => old,
  );
  const { stated } = done;
  assert.ok(done.made !== undefined && stated !== undefined);
  const bytes = o.spoil === undefined ? done.made : await o.spoil(done.made, done);
  const { answer } = await carryOut(
    { files: { input: given, next: given }, today: TODAY, work: { is: 'check', change }, stated },
    (which) => (which === 'next' ? bytes : old),
  );
  const book = await openBook(bytes, name);
  return {
    bytes,
    told: { notes: [], notUpdated: [], asText: [], sends: [], ...done.answer } as unknown as Added['told'],
    seen: answer as unknown as Verified,
    at: async (sheet, ref) => {
      const { grid } = (await book.sheet(sheet)) ?? assert.fail(sheet);
      const [, letters = '', row = ''] = /^([A-Z]+)(\d+)$/.exec(ref) ?? [];
      const column = [...letters].reduce((all, c) => all * 26 + c.charCodeAt(0) - 64, 0);
      const { formula, shown } = grid.cell(Number(row), column);
      return formula ?? shown;
    },
    part: (part) => partIn(bytes, part),
  };
}
