import type { WordsLine, WordsOnPage } from '../../documents/pdf/words.ts';
import { XinuError } from '../../errors.ts';
import { checkOcr } from '../checks/ocr.ts';
import { dense, macPages } from '../checks/reading.ts';
import { readIn } from '../folder.ts';
import { type JobWork, type Made, counting } from '../types.ts';
import { stem } from './pages.ts';

const NEXT = 'made';
/** Dots an inch at which a page is drawn to be read. */
const DPI = 200;
/** Pages that one step draws and reads, as their pictures are large. */
const AT_ONCE = 20;
const MOST_LINES = 5_000;

const isPoint = (v: unknown): boolean =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const isLine = (v: unknown): v is WordsLine => {
  if (typeof v !== 'object' || v === null) return false;
  const { text, corners } = v as Record<string, unknown>;
  return typeof text === 'string' && Array.isArray(corners) && corners.length === 4 && corners.every(isPoint);
};

/** Puts words behind the pages of a scan that have none (rule 16). The file stays as it is, and the words are added. */
export async function ocr(job: JobWork<'pdf.ocr'>): Promise<Made> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const own = await job.texts(input);
  const mac = await macPages(job, input.file, 'Reading the pages');
  // A page that either reader finds words on has them already.
  const bare = own.flatMap((text, i) => (dense(text) + dense(mac[i]?.text ?? '') === '' ? [i] : []));
  if (bare.length === 0)
    throw new XinuError('invalid_argument', 'every page of this file has words that can be found already');
  const pages: WordsOnPage[] = [];
  for (let from = 0; from < bare.length; from += AT_ONCE)
    pages.push(...(await recognised(job, input.file, bare, from)));
  const found = pages.filter((p) => p.lines.length > 0);
  if (found.length === 0)
    throw new XinuError(
      'not_found',
      'no words were found on the pages of this file, so there is nothing to add',
    );
  const made = await job.write({ op: 'words', pages: found });
  const sha256 = await job.put(NEXT, made.bytes);
  const leadsOut = made.answer['leadsOut'] as string[] | undefined;
  const empty = pages.flatMap((p) => (p.lines.length === 0 ? [p.page + 1] : []));
  return {
    files: [
      {
        ...{ name: `${stem(input.name)} searchable.pdf`, file: NEXT, sha256 },
        ...{ mediaType: 'application/pdf', pages: own.length },
        ...(leadsOut === undefined || leadsOut.length === 0 ? {} : { leadsOut }),
      },
    ],
    checks: await checkOcr(job, {
      source: input.file,
      next: NEXT,
      was: { own, mac },
      pages,
      problem: made.problem,
    }),
    notes: [
      'A program has read the words off the pictures, so single letters and numbers can be wrong. What counts is what the page shows.',
      ...(empty.length === 0 ? [] : [`No words were found on: ${empty.join(', ')}.`]),
      ...made.notes,
    ],
  };
}

async function recognised(
  job: JobWork<'pdf.ocr'>,
  file: string,
  all: readonly number[],
  from: number,
): Promise<WordsOnPage[]> {
  const bare = all.slice(from, from + AT_ONCE);
  const drawn = await job.docs(counting('Drawing page', all.length, from), {
    ...{ op: 'render', files: [file], dpi: DPI, form: 'png' },
    pages: bare.map((n) => ({ file: 0, page: n + 1 })),
  });
  const step = drawn.slice(job.folder.length + 1);
  const { languages } = job.options;
  const read = await job.docs(counting('Reading page', all.length, from), {
    ...{ op: 'ocr', files: bare.map((_, i) => `${step}/p-${i + 1}.png`) },
    ...(languages === undefined ? {} : { languages }),
  });
  const lines = JSON.parse((await readIn(read, 'words.json')).toString('utf8')) as unknown;
  const isWhole =
    Array.isArray(lines) &&
    lines.length === bare.length &&
    lines.every((l) => Array.isArray(l) && l.length <= MOST_LINES && l.every(isLine));
  if (!isWhole) throw new XinuError('tool_failed', 'the words of the pages came in another form');
  return bare.map((page, i) => ({
    page,
    lines: (lines as WordsLine[][])[i]?.filter((l) => dense(l.text) !== '') ?? [],
  }));
}
