import { XinuError } from '../../errors.ts';
import { checkDraft } from '../checks/numbers.ts';
import { dense } from '../checks/reading.ts';
import { type JobWork, type Made, type MediaType, WORD } from '../types.ts';
import { stem } from './pages.ts';

const NEXT = 'made.docx';
/** On the card and in every answer: nobody takes such a file for a copy of the pages. */
export const DRAFT_NOTE = 'Draft: layout not kept';

/** The text of the pages as a Word file (rule 27). Pictures, columns and looks of the pages are not in it. */
export async function toWord(job: JobWork<'pdf.to_word'>): Promise<Made> {
  const pages = await textsFor(job);
  const markdown = pages.map(pageAsText).join('\n\n\\newpage\n\n');
  return draftOf(job, pages, {
    bytes: await job.build({ kind: 'docx', markdown }),
    file: NEXT,
    mediaType: WORD,
  });
}

/** What the pages say. A scan has to get its words first. */
export async function textsFor(job: Pick<JobWork, 'inputs' | 'texts'>): Promise<string[]> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const pages = await job.texts(input);
  if (pages.every((text) => dense(text) === ''))
    throw new XinuError(
      'not_found',
      'no page of this file has words, as its pages are pictures. Run pdf.ocr on it first',
    );
  return pages;
}

export async function draftOf(
  job: Pick<JobWork, 'inputs' | 'put' | 'textsOf'>,
  pages: readonly string[],
  o: { bytes: Buffer; file: string; mediaType: MediaType },
): Promise<Made> {
  const { bytes, file, mediaType } = o;
  const sha256 = await job.put(file, bytes);
  const bare = pages.flatMap((text, i) => (dense(text) === '' ? [i + 1] : []));
  const ending = file.slice(file.lastIndexOf('.'));
  return {
    files: [
      {
        name: `${stem(job.inputs[0]?.name ?? '')} (draft)${ending}`,
        file,
        sha256,
        mediaType,
        note: DRAFT_NOTE,
      },
    ],
    checks: await checkDraft(job, file, pages),
    notes: [
      'This is a draft with the text of the pages. Their layout, pictures and fonts are not in it, so the owner has to look it over before anybody else gets it.',
      ...(bare.length === 0 ? [] : [`No words were found on: ${bare.join(', ')}.`]),
    ],
  };
}

/** Every sign that Markdown takes for a mark, so that the words of the page stay what they are. */
const plain = (text: string): string => text.replaceAll(/[\\`*_{}[\]()#+\-.!|>~$]/g, '\\$&');

/** The lines of a page: rows with the same number of cells become a table, everything else a line of text. */
function pageAsText(text: string): string {
  const out: string[] = [];
  for (const { rows, isTable } of partsOf(text)) {
    if (!isTable) {
      // Two blanks at its end keep a line apart from the next one.
      out.push(rows.map((r) => plain(r.join(' '))).join('  \n'));
      continue;
    }
    const line = (cells: readonly string[]): string => `| ${cells.map(plain).join(' | ')} |`;
    const [head = [], ...rest] = rows;
    out.push([line(head), `|${head.map(() => ' --- |').join('')}`, ...rest.map(line)].join('\n'));
  }
  return out.join('\n\n');
}

export interface Part {
  rows: string[][];
  isTable: boolean;
}
/** The parts of a page in their order. The reader puts a tab where a line has a wide gap. */
export function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  for (const line of text.split('\n')) {
    const cells = line.split('\t').map((c) => c.trim());
    if (cells.every((c) => c === '')) continue;
    const last = parts.at(-1);
    const width = last?.rows[0]?.length ?? 0;
    if (last !== undefined && width === cells.length) last.rows.push(cells);
    else parts.push({ rows: [cells], isTable: cells.length > 1 });
  }
  // One line with a gap is no table yet.
  return parts.map((p) => ({ ...p, isTable: p.isTable && p.rows.length > 1 }));
}
