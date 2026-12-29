import type { NewCell, NewColumn, NewSheet } from '../../documents/make/spec.ts';
import { type JobWork, type Made, WORKBOOK } from '../types.ts';
import { type Part, draftOf, partsOf, textsFor } from './to-word.ts';

const NEXT = 'made.xlsx';

/** The text and the tables of the pages as a workbook, each table on a sheet of its own (rule 27). */
export async function toWorkbook(job: JobWork<'pdf.to_workbook'>): Promise<Made> {
  const pages = await textsFor(job);
  const sheets = pages.flatMap((text, i) => {
    const parts = partsOf(text);
    return parts.map((part, k) =>
      sheetOf(part, parts.length === 1 ? `Page ${i + 1}` : `Page ${i + 1} part ${k + 1}`),
    );
  });
  const bytes = await job.build({ kind: 'xlsx', sheets });
  return draftOf(job, pages, { bytes, file: NEXT, mediaType: WORKBOOK });
}

/** `A` to `Z`, then `AA`: a name without a figure, as every figure of the new file is held against the pages. */
const letter = (i: number): string =>
  (i < 26 ? '' : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
/** A number that has one reading everywhere: no zero in front, and no mark that is a thousand in one country and a part in another. */
const PLAIN = /^-?(?:0|[1-9]\d{0,14})(?:\.(?:\d{1,2}))?$/;

function sheetOf({ rows, isTable }: Part, name: string): NewSheet {
  const width = Math.max(...rows.map((r) => r.length));
  const [first = [], ...rest] = rows;
  const isHead =
    isTable &&
    first.every((c) => c !== '' && !PLAIN.test(c)) &&
    new Set(first.map((c) => c.toLowerCase())).size === first.length;
  const body = isHead ? rest : rows;
  const columns = Array.from({ length: width }, (_, i): NewColumn => {
    const values = body.map((r) => r[i] ?? '').filter((v) => v !== '');
    const decimals = new Set(values.map((v) => v.split('.')[1]?.length ?? 0));
    // With other decimals one of them would be shown with a figure that the page has not.
    const isNumber = values.length > 0 && values.every((v) => PLAIN.test(v)) && decimals.size === 1;
    return {
      name: isHead ? (first[i] ?? letter(i)) : letter(i),
      ...(isNumber ? { type: 'number', decimals: [...decimals][0] ?? 0 } : { type: 'text' }),
    };
  });
  return {
    name,
    columns,
    rows: body.map((r) =>
      columns.map(({ type }, i): NewCell => {
        const value = r[i] ?? '';
        return value === '' ? null : type === 'number' ? { n: value } : value;
      }),
    ),
  };
}
