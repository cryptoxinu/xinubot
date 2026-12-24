import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open } from '../../../src/documents/parse.ts';
import { mapOf, readWhole } from '../../../src/documents/describe.ts';
import { runQuery } from '../../../src/documents/query/run.ts';
import type { Book } from '../../../src/documents/xlsx/workbook.ts';
import { DocFault } from '../../../src/documents/limits.ts';
import type { QueryResult, SheetQuery, TableInfo, WorkbookMap } from '../../../src/documents/types.ts';

export async function openBook(bytes: Buffer, name = 'book.xlsx'): Promise<Book> {
  const opened = await open(bytes, name);
  return 'book' in opened ? opened.book : assert.fail('it is a workbook');
}
export const tagOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const csv = (text: string): Buffer => Buffer.from(text);

export async function describe(
  bytes: Buffer,
  o: { name?: string; after?: string } = {},
): Promise<WorkbookMap> {
  const { name = 'book.xlsx', after } = o;
  const book = await openBook(bytes, name);
  return mapOf(
    book,
    { name, kind: book.kind, tag: tagOf(bytes), size: bytes.length },
    await readWhole(book),
    after,
  );
}
/** All tables of all sheets, from a map that fits in one answer. */
export const tablesIn = async (bytes: Buffer): Promise<TableInfo[]> =>
  (await describe(bytes)).sheets.flatMap((s) => s.tables);

export const ask = async (bytes: Buffer, q: SheetQuery): Promise<QueryResult> =>
  runQuery(await openBook(bytes), tagOf(bytes), q);

export const refuses = (work: Promise<unknown>, words: RegExp, code = 'invalid_argument'): Promise<void> =>
  assert.rejects(work, (e) => {
    assert.ok(e instanceof DocFault, String(e));
    assert.equal(e.code, code, e.message);
    assert.match(e.message, words);
    return true;
  });
