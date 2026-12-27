import { drawnIn, isBlack } from '../picture.ts';
import { readIn } from '../folder.ts';
import { askedOf } from '../kinds/pages.ts';
import { targetsIn } from '../kinds/redact.ts';
import { textsFor } from '../kinds/to-word.ts';
import {
  type Check,
  type JobKind,
  type JobWork,
  type MediaType,
  type Place,
  WORD,
  WORKBOOK,
  counting,
} from '../types.ts';
import { hiddenIn } from './hidden.ts';
import { checkDraft } from './numbers.ts';
import { checkOcr } from './ocr.ts';
import { checkPages } from './pages.ts';
import { dense, macPages, macWords, named } from './reading.ts';
import { areaOf, leftIn } from './redact.ts';

/** What the owner can give back for each kind. */
export const TAKES: Readonly<Record<JobKind, readonly MediaType[]>> = {
  ...{ 'pdf.pages': ['application/pdf'], 'pdf.ocr': ['application/pdf'], 'pdf.redact': ['application/pdf'] },
  ...{ 'pdf.compare': ['application/pdf'], 'pdf.to_images': ['image/png', 'application/pdf'] },
  ...{ 'pdf.to_word': [WORD], 'pdf.to_workbook': [WORKBOOK] },
};
const isOf = <K extends JobKind>(job: JobWork, kind: K): job is JobWork<K> & JobWork =>
  job.options.kind === kind;

/**
 * Holds a file that the owner made in a program of their own against what was wanted (rule 29). Null: the kind has no
 * checker. Nothing here says how the file was made, as nobody knows it.
 */
export async function checkReturned(job: JobWork, next: string): Promise<Check[] | null> {
  if (isOf(job, 'pdf.pages')) return checkPages(job, next, await askedOf(job), new Map());
  if (isOf(job, 'pdf.redact')) return checkBlackout(job, next);
  if (isOf(job, 'pdf.ocr')) return checkWords(job, next);
  if (isOf(job, 'pdf.to_word') || isOf(job, 'pdf.to_workbook'))
    return checkDraft(job, next, await textsFor(job));
  return null;
}

async function checkWords(job: JobWork<'pdf.ocr'>, next: string): Promise<Check[]> {
  const [input] = job.inputs;
  if (input === undefined) return [];
  const own = await job.texts(input);
  const mac = await macPages(job, input.file, 'Reading the pages');
  const bare = own.flatMap((text, i) => (dense(text) + dense(mac[i]?.text ?? '') === '' ? [i] : []));
  // Which words their program has found is not known here, only that there are some.
  const all = await checkOcr(job, {
    ...{ source: input.file, next, was: { own, mac }, problem: null },
    pages: bare.map((page) => ({ page, lines: [] })),
  });
  const now = await job.textsOf(next);
  const without = bare.filter((i) => dense(now[i] ?? '') === '').map((i) => i + 1);
  return [
    ...all.filter((c) => !['only words added', 'every page has words'].includes(c.name)),
    without.length === 0
      ? { name: 'every page has words', ok: true }
      : { name: 'every page has words', ok: false, detail: `${named(without)} have none` },
  ];
}

async function checkBlackout(job: JobWork<'pdf.redact'>, next: string): Promise<Check[]> {
  const [input] = job.inputs;
  if (input === undefined) return [];
  const targets = targetsIn(job.options.targets);
  const places = job.options.targets.flatMap((g): Place[] => {
    if ('text' in g) return [];
    const [left, top, right, bottom] = g.rect;
    return [{ page: g.page, area: { left, top, right, bottom }, by: 'owner' }];
  });
  const was = await job.texts(input);
  const mac = await macWords(job, next, 'Reading the new file');
  const count: Check = {
    ...{ name: 'page count', ok: mac.length === was.length },
    detail: `${mac.length} of ${was.length}`,
  };
  // With its fields and its comments, which `words` has and the text of a page has not.
  const texts = mac.map((p) => `${p.text}\n${p.words.map((w) => w.text).join(' ')}`);
  const hidden = await hiddenIn(await readIn(job.folder, next), targets);
  const under = places.flatMap(({ page, area: a }) => {
    const isThere = mac[page - 1]?.words.some(({ area: w }) => {
      const [x, y] = w === undefined ? [-1, -1] : [(w.left + w.right) / 2, (w.top + w.bottom) / 2];
      return x > a.left && x < a.right && y > a.top && y < a.bottom;
    });
    return isThere === true ? [page] : [];
  });
  return [
    count,
    await leftIn(job, next, texts, targets),
    hidden.length === 0
      ? { name: 'nothing beside the pages', ok: true }
      : { name: 'nothing beside the pages', ok: false, detail: hidden.join('; ') },
    ...(places.length === 0 ? [] : [await blackAt(job, next, places, under)]),
  ];
}

async function blackAt(
  job: JobWork<'pdf.redact'>,
  next: string,
  places: readonly Place[],
  under: readonly number[],
): Promise<Check> {
  const name = 'every place is black';
  const pages = [...new Set(places.map((p) => p.page))];
  const folder = await job.docs(counting('Checking page', pages.length), {
    ...{ op: 'render', files: [next], dpi: 150, form: 'raw' },
    pages: pages.map((page) => ({ file: 0, page })),
  });
  const drawn = await drawnIn(folder, pages.length);
  const wrong = new Set(under);
  for (const [i, page] of pages.entries()) {
    const now = drawn[i];
    const areas = places.filter((p) => p.page === page).map(areaOf);
    if (now === undefined || !(await isBlack(now, areas))) wrong.add(page);
  }
  const all = [...wrong].sort((a, b) => a - b);
  return all.length === 0
    ? { name, ok: true }
    : { name, ok: false, detail: `on ${named(all)} a marked place is not black, or has words under it` };
}
