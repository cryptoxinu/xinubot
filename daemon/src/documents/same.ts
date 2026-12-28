import type { Opened } from './parse.ts';
import type { Grid } from './grid.ts';
import { broken } from './limits.ts';
import type { Book } from './xlsx/workbook.ts';

/** Where the comparison reached. A difference in the file type or structure can end it before any content. */
export type Compared = 'kind' | 'sheets' | 'length' | 'cells' | 'text';
interface Comparison {
  isSame: boolean;
  compared: Compared;
}
/**
 * Whether two files hold the same. SharePoint writes marks of its own into an Office file that is put there, so its bytes
 * are not those that were sent (L45c). What was not compared, such as pictures and the look of a text, nobody may claim.
 */
export async function sameContent(a: Opened, b: Opened): Promise<Comparison> {
  if ('book' in a && 'book' in b) return compareBooks(a.book, b.book);
  if ('book' in a || 'book' in b || a.doc.kind !== b.doc.kind) return { isSame: false, compared: 'kind' };
  if (a.doc.count !== b.doc.count) return { isSame: false, compared: 'length' };
  for (let i = 0; i < a.doc.count; i++)
    if ((await a.doc.unit(i)).text !== (await b.doc.unit(i)).text) return { isSame: false, compared: 'text' };
  return { isSame: true, compared: 'text' };
}
async function compareBooks(a: Book, b: Book): Promise<Comparison> {
  if (a.kind !== b.kind) return { isSame: false, compared: 'kind' };
  const sheets = (book: Book): string => JSON.stringify(book.entries.map((e) => [e.name, e.visibility]));
  if (sheets(a) !== sheets(b)) return { isSame: false, compared: 'sheets' };
  for (const { name } of a.entries) {
    const [x, y] = [await a.sheet(name), await b.sheet(name)];
    if (x === null || y === null) throw broken('a listed sheet could not be opened');
    if (!isSameGrid(x.grid, y.grid)) return { isSame: false, compared: 'cells' };
  }
  return { isSame: true, compared: 'cells' };
}
/** Each cell in its own place, so that a value that has moved into another row is another one. */
function isSameGrid(a: Grid, b: Grid): boolean {
  if (a.cells !== b.cells || a.rows !== b.rows) return false;
  for (let i = 0; i < a.rows; i++) {
    const [[from, to], [first, last]] = [a.bounds(i), b.bounds(i)];
    if (a.rowNumber(i) !== b.rowNumber(i) || from !== first || to !== last) return false;
    for (let cell = from; cell < to; cell++)
      if (a.columnOf(cell) !== b.columnOf(cell) || !a.holdsSame(cell, b, cell)) return false;
  }
  return true;
}
