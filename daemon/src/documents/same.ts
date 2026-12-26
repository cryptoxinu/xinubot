import type { Opened } from './parse.ts';
import type { Grid } from './grid.ts';
import type { Book } from './xlsx/workbook.ts';

/**
 * Whether two files hold the same for whoever reads them. SharePoint writes marks of its own into an Office file that is
 * put there, so its bytes are not those that were sent (L45c).
 */
export async function isSameContent(a: Opened, b: Opened): Promise<boolean> {
  if ('book' in a || 'book' in b) return 'book' in a && 'book' in b && isSameBook(a.book, b.book);
  if (a.doc.kind !== b.doc.kind || a.doc.count !== b.doc.count) return false;
  for (let i = 0; i < a.doc.count; i++)
    if ((await a.doc.unit(i)).text !== (await b.doc.unit(i)).text) return false;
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
function isSameGrid(a: Grid, b: Grid): boolean {
  if (a.cells !== b.cells) return false;
  for (let cell = 0; cell < a.cells; cell++)
    if (
      a.columnOf(cell) !== b.columnOf(cell) ||
      a.formulas.get(cell) !== b.formulas.get(cell) ||
      a.shown(cell) !== b.shown(cell)
    )
      return false;
  for (let i = 0; i < a.rows; i++) if (a.rowNumber(i) !== b.rowNumber(i)) return false;
  return true;
}
