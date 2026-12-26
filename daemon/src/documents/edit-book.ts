import { planRows } from './append.ts';
import { type LocalChange, type OneCell, cellsIn, rowsOf, setsOf } from './edits.ts';
import { checkFit, place } from './fit.ts';
import { DocFault, wrong } from './limits.ts';
import type { Package } from './package.ts';
import { appendCsv, patchCsv } from './patch/csv.ts';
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

/** Sets cells of a workbook or a text file, or adds rows to a table of it, once every value fits its column (rules 15, 15a, 16 and 23). */
export async function editBook(
  bytes: Buffer,
  book: Book,
  o: { changes: readonly LocalChange[]; formulasAsText: boolean; onSigned?: OwnersWord },
): Promise<EditedBook> {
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
