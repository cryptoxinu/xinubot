import assert from 'node:assert/strict';
import type { AppendRows, ArrangeRows, LocalChange } from '../../../src/documents/edits.ts';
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
  /** `counts`: of an edit that brings cells. One that arranges rows counts those that go and those that move. */
  seen: Omit<Verified, 'counts'> & { counts: { cells: number; derived: number } };
  /** The formula of a cell, or how it shows: `=B5*C5`, `12`, or nothing. */
  at: (sheet: string, ref: string) => Promise<string>;
  part: (name: string) => Promise<string>;
}

export async function partIn(bytes: Buffer, name: string): Promise<string> {
  const p = await Package.open(bytes);
  return Buffer.concat(await Array.fromAsync(p.stream(name))).toString('utf8');
}

interface How {
  onSigned?: OwnersWord;
  name?: string;
  isUntrusted?: boolean;
  /** The writer does more or less than it says. */
  spoil?: (bytes: Buffer, done: Done) => Promise<Buffer>;
}
export const added = (
  old: Buffer,
  table: AppendRows['table'],
  rows: AppendRows['rows'],
  o: How & { after?: number } = {},
): Promise<Added> => {
  const { after, ...how } = o;
  return changed(old, [{ op: 'append', table, rows, ...(after === undefined ? {} : { after }) }], how);
};
export const arranged = (
  old: Buffer,
  table: ArrangeRows['table'],
  how: Pick<ArrangeRows, 'remove' | 'sort'>,
  o: How = {},
): Promise<Added> => changed(old, [{ op: 'arrange', table, ...how }], o);

/** Changes a workbook by one step and checks it by the other one, as two processes do it. */
export async function changed(old: Buffer, changes: LocalChange[], o: How = {}): Promise<Added> {
  const { name = 'book.xlsx' } = o;
  const change: Change = {
    ...{ op: 'cells', changes, formulasAsText: o.isUntrusted === true },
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
    seen: answer as unknown as Added['seen'],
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
