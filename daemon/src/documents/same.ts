import type { Opened } from './parse.ts';
import type { Grid } from './grid.ts';
import type { Book } from './xlsx/workbook.ts';

/** What of two files was held against each other: every cell of a workbook, and of any other file its text alone. */
export type Compared = 'cells' | 'text';
/**
 * Whether two files hold the same. SharePoint writes marks of its own into an Office file that is put there, so its bytes
 * are not those that were sent (L45c). What was not compared, such as pictures and the look of a text, nobody may claim.
 */
export async function sameContent(a: Opened, b: Opened): Promise<{ isSame: boolean; compared: Compared }> {
  if ('book' in a || 'book' in b)
    return { isSame: 'book' in a && 'book' in b && (await isSameBook(a.book, b.book)), compared: 'cells' };
  return { isSame: await isSameText(a.doc, b.doc), compared: 'text' };
}
type Doc = Extract<Opened, { doc: unknown }>['doc'];
async function isSameText(a: Doc, b: Doc): Promise<boolean> {
  if (a.kind !== b.kind || a.count !== b.count) return false;
  for (let i = 0; i < a.count; i++) if ((await a.unit(i)).text !== (await b.unit(i)).text) return false;
  return true;
}
async function isSameBook(a: Book, b: Book): Promise<boolean> {
  const names = (book: Book): string => JSON.stringify(book.entries.map((e) => [e.name, e.hidden]));
  if (a.kind !== b.kind || names(a) !== names(b)) return false;
  for (const { name } of a.entries) {
    const [x, y] = [await a.sheet(name), await b.sheet(name)];
    if (x === null || y === null || !isSameGrid(x.grid, y.grid)) return false;
  }
  return true;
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
