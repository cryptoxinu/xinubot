import { planRows } from './append.ts';
import { planArranged } from './arrange.ts';
import { type LocalChange, type OneCell, arrangedOf, cellsIn, rowsOf, setsOf } from './edits.ts';
import { checkFit, place } from './fit.ts';
import { DocFault, wrong } from './limits.ts';
import type { Package } from './package.ts';
import { patchArranged } from './patch/arrange.ts';
import { appendCsv, arrangeCsv, patchCsv } from './patch/csv.ts';
import { patchRows } from './patch/rows.ts';
import { patchWorkbook } from './patch/workbook.ts';
import type { OwnersWord } from './signed.ts';
import type { StatedSpan } from './verify.ts';
import type { Book } from './xlsx/workbook.ts';

/** What the writer states of its work. The verifier believes nothing of it. */
export interface Stated {
  cells: OneCell[];
  manifest: StatedSpan[];
  derived: { sheet: string; ref: string }[];
}
export interface EditedBook {
  bytes: Buffer;
  stated: Stated;
  notUpdated: string[];
  asText: string[];
  sends: string[];
  notes: string[];
  /** Signatures that are not in the copy (R-548). */
  takenOut?: string[];
  /** Something in it may be a signature, and nobody can tell: the file itself stays as it is. */
  isUnsure?: boolean;
}

/** Sets cells of a workbook or a text file, adds rows to a table of it or arranges those that it has (rules 15 to 16 and 23). */
export async function editBook(
  bytes: Buffer,
  book: Book,
  o: { changes: readonly LocalChange[]; formulasAsText: boolean; onSigned?: OwnersWord; signs?: true },
): Promise<EditedBook> {
  if (book.kind === 'ofx')
    throw wrong(
      'this is an export of a bank or a broker. It is read and never changed: put what the owner wants changed into a tracker or a new file',
    );
  const added = rowsOf(o.changes);
  if (added !== null) {
    if (o.changes.length > 1)
      throw wrong(
        'new rows are an edit of their own. Give `append` alone in `changes`, and set cells afterwards',
      );
    const plan = await planRows(book, added);
    if (book.fields !== undefined) {
      const { manifest, ...made } = appendCsv(bytes, book, plan, o);
      return { ...made, stated: { cells: [], manifest, derived: [] }, notUpdated: [], sends: [] };
    }
    const { manifest, derived, emptied, ...made } = patchRows(bytes, plan, o);
    return { ...made, stated: { cells: emptied, manifest, derived } };
  }
  const arranged = arrangedOf(o.changes);
  if (arranged !== null) {
    if (o.changes.length > 1)
      throw wrong(
        'taking rows out and sorting them is an edit of its own. Give `arrange` alone in `changes`, and change cells before or afterwards',
      );
    const plan = await planArranged(book, arranged);
    if (book.fields !== undefined) {
      const { bytes: made, manifest } = arrangeCsv(bytes, book, plan);
      const stated = { cells: [], manifest, derived: [] };
      return { bytes: made, stated, notUpdated: [], sends: [], asText: [], notes: plan.notes };
    }
    const { manifest, derived, emptied, ...made } = patchArranged(bytes, plan, o);
    return { ...made, stated: { cells: emptied, manifest, derived } };
  }
  const placed = await place(book, cellsIn(setsOf(o.changes)));
  for (const p of placed) checkFit(p);
  const cells = placed.map((p) => p.cell);
  if (book.fields !== undefined) {
    const { manifest, ...made } = patchCsv(bytes, book, placed, o);
    return { ...made, stated: { cells, manifest, derived: [] }, notUpdated: [], sends: [] };
  }
  const { manifest, derived, emptied, ...made } = patchWorkbook(bytes, cells, o);
  return { ...made, stated: { cells: [...cells, ...emptied], manifest, derived } };
}
export const partOfBook = (p: Package): string => {
  const main = p.related('', 'officeDocument');
  if (main === null) throw new DocFault('invalid_file', 'it is no Office file');
  return main;
};
