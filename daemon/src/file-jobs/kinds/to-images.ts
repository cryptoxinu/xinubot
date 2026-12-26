import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pagesIn } from '../../documents/pdf/pages.ts';
import { XinuError } from '../../errors.ts';
import { sha256Of } from '../folder.ts';
import { MOST_PICTURES } from '../options.ts';
import { pngSize } from '../picture.ts';
import { macPages, named } from '../checks/reading.ts';
import { type JobWork, type Made, counting } from '../types.ts';
import { stem } from './pages.ts';

/** One picture for each page that was asked for (rule 17). */
export async function toImages(job: JobWork<'pdf.to_images'>): Promise<Made> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const { pages: text, maxEdge } = job.options;
  const own = await job.texts(input);
  const wanted = pagesIn(text, own.length);
  if (wanted.length > MOST_PICTURES)
    throw new XinuError(
      'too_large',
      `these are ${wanted.length} pages, and one job makes at most ${MOST_PICTURES} pictures. Ask for fewer pages`,
    );
  const sizes = await macPages(job, input.file, 'Reading the pages');
  const folder = await job.docs(counting('Drawing page', wanted.length), {
    ...{ op: 'render', files: [input.file], edge: maxEdge, form: 'png' },
    pages: wanted.map((n) => ({ file: 0, page: n + 1 })),
  });
  const step = folder.slice(job.folder.length + 1);
  const files: Made['files'] = [];
  const wrong: number[] = [];
  for (const [i, n] of wanted.entries()) {
    const file = `${step}/p-${i + 1}.png`;
    const bytes = await readFile(join(job.folder, file)).catch(() => null);
    if (bytes === null) continue;
    const [size, page] = [pngSize(bytes), sizes[n]];
    const scale = maxEdge / Math.max(page?.width ?? 0, page?.height ?? 0);
    const isRight =
      size !== null &&
      page !== undefined &&
      Math.abs(size[0] - page.width * scale) <= 1 &&
      Math.abs(size[1] - page.height * scale) <= 1;
    if (!isRight) wrong.push(n + 1);
    const name = `${stem(input.name)} page ${n + 1}.png`;
    files.push({ name, file, sha256: sha256Of(bytes), mediaType: 'image/png' });
  }
  return {
    files,
    checks: [
      { name: 'count', ok: files.length === wanted.length, detail: `${files.length} of ${wanted.length}` },
      wrong.length === 0
        ? { name: 'size', ok: true }
        : { name: 'size', ok: false, detail: `${named(wrong)} came in another size` },
    ],
  };
}
