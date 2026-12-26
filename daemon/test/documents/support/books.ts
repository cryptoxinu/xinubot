import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open } from '../../../src/documents/parse.ts';
import { mapOf, readWhole } from '../../../src/documents/describe.ts';
import { type ReadArgs, readDoc } from '../../../src/documents/text.ts';
import { runQuery } from '../../../src/documents/query/run.ts';
import type { Book } from '../../../src/documents/xlsx/workbook.ts';
import { DocFault } from '../../../src/documents/limits.ts';
import type {
  DocResult,
  QueryResult,
  SheetQuery,
  TableInfo,
  WorkbookMap,
} from '../../../src/documents/types.ts';

/** A day that stays, so that no test turns out otherwise in another year. */
export const TODAY = '2026-12-24';

export async function openBook(bytes: Buffer, name = 'book.xlsx'): Promise<Book> {
  const opened = await open(bytes, name, { today: TODAY });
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
export const tablesIn = async (bytes: Buffer, name?: string): Promise<TableInfo[]> =>
  (await describe(bytes, name === undefined ? {} : { name })).sheets.flatMap((s) => s.tables);

export const ask = async (bytes: Buffer, q: SheetQuery, name?: string): Promise<QueryResult> =>
  runQuery(await openBook(bytes, name), tagOf(bytes), q);

/** What `doc.read` answers, and that it is never more than a model may get at once. */
export async function readFile(bytes: Buffer, o: ReadArgs = {}, name = 'file'): Promise<DocResult> {
  const opened = await open(bytes, name, { today: TODAY });
  assert.ok('doc' in opened, 'it is a text and no table');
  const answer = await readDoc(opened.doc, tagOf(bytes), o);
  assert.ok(Buffer.byteLength(JSON.stringify(answer)) / 3.5 <= 4000, 'at most 4,000 tokens');
  return answer;
}

export const refuses = (work: Promise<unknown>, words: RegExp, code = 'invalid_argument'): Promise<void> =>
  assert.rejects(work, (e) => {
    assert.ok(e instanceof DocFault, String(e));
    assert.equal(e.code, code, e.message);
    assert.match(e.message, words);
    return true;
  });
