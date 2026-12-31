import { extname } from 'node:path';
import { pagesIn } from '../../documents/pdf/pages.ts';
import type { Area } from '../../documents/pdf/words.ts';
import { XinuError } from '../../errors.ts';
import { type From, checkPages } from '../checks/pages.ts';
import type { JobWork, Made } from '../types.ts';

const NEXT = 'made';

/** Pages of one file or several in the order given (rule 15), by the page code of the documents. */
export async function pages(job: JobWork<'pdf.pages'>): Promise<Made> {
  const { take, signed } = job.options;
  const asked = await askedOf(job);
  const made = await job.write({
    op: 'take',
    take: take.map(({ input, pages: text, rotate }) => ({
      ...{ input: input - 1, pages: text },
      ...(rotate === undefined ? {} : { turn: rotate }),
    })),
    ...(signed === undefined ? {} : { onSigned: signed }),
  });
  const sha256 = await job.put(NEXT, made.bytes);
  const alone = { name: 'only these pages', ok: made.problem === null };
  return {
    files: [{ name: nameOf(job), file: NEXT, sha256, mediaType: 'application/pdf', pages: asked.length }],
    checks: [
      made.problem === null ? alone : { ...alone, detail: made.problem },
      ...(await checkPages(job, NEXT, asked, goneIn(made.answer['areas']))),
    ],
    notes: made.notes,
  };
}

/** The pages of the new file in their order, from the request and the sources. */
export async function askedOf(
  job: Pick<JobWork<'pdf.pages'>, 'options' | 'inputs' | 'texts' | 'maxPages'>,
): Promise<From[]> {
  const counts: number[] = [];
  for (const input of job.inputs) counts.push((await job.texts(input)).length);
  const asked = job.options.take.flatMap(({ input, pages: text, rotate }) =>
    pagesIn(text, counts[input - 1] ?? 0).map((n) => ({
      ...{ file: job.inputs[input - 1]?.file ?? '', page: n + 1, turn: rotate ?? 0 },
    })),
  );
  if (asked.length > job.maxPages)
    throw new XinuError(
      'too_large',
      `the new file would have ${asked.length} pages, and ${job.maxPages} is the most`,
    );
  return asked;
}

/** What the checker of the documents says of places where a signature has gone. */
function goneIn(areas: unknown): Map<number, Area[]> {
  const out = new Map<number, Area[]>();
  for (const { page, area } of (Array.isArray(areas) ? areas : []) as { page: number; area: Area }[])
    out.set(page, [...(out.get(page) ?? []), area]);
  return out;
}

/** The name of an input without its ending. */
export const stem = (name: string): string => {
  const own = name.slice(0, name.length - extname(name).length);
  return own === '' ? 'file' : own.slice(0, 120);
};
const nameOf = ({ inputs }: Pick<JobWork, 'inputs'>): string =>
  inputs.length === 1
    ? `${stem(inputs[0]?.name ?? '')} pages.pdf`
    : `${stem(inputs[0]?.name ?? '')} and more.pdf`;
