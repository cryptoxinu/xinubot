import { XinuError } from '../../errors.ts';
import { checkOcr } from '../checks/ocr.ts';
import { dense, macPages, seenOn } from '../checks/reading.ts';
import type { JobWork, Made } from '../types.ts';
import { stem } from './pages.ts';

const NEXT = 'made';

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
  const pages = await seenOn(job, input.file, bare, job.options.languages);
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
