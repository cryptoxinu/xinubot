import { rm } from 'node:fs/promises';
import { othersFirst } from '../../clock.ts';
import { Unread } from '../../documents/parser-process.ts';
import type { Target } from '../../documents/pdf/targets.ts';
import { XinuError } from '../../errors.ts';
import { drawnIn, isBlack, isBlackedOut } from '../picture.ts';
import { askedOf } from '../kinds/pages.ts';
import { targetsIn } from '../kinds/redact.ts';
import { textsFor } from '../kinds/to-word.ts';
import {
  type Check,
  type JobKind,
  type JobWork,
  type MediaType,
  type Place,
  type Says,
  WORD,
  WORKBOOK,
} from '../types.ts';
import { checkDraft } from './numbers.ts';
import { checkOcr } from './ocr.ts';
import { checkPages } from './pages.ts';
import { inLines } from './places.ts';
import { dense, macPages, macWords, named, seenOn } from './reading.ts';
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

const LEFT = 'nothing left over';
const BESIDE = 'nothing beside the pages';
const UNDER = 'nothing under something else';
const PICTURES = 'the words in its pictures';
const BLACK = 'every place is black';
const REST = 'the rest looks the same';

/**
 * One look at a file that somebody else's program has made. What stands in the way of it says nothing against the file: then it
 * counts as not made, and the owner is told.
 */
async function tried(
  job: Pick<JobWork, 'signal'>,
  name: string,
  look: () => Promise<Verdict>,
): Promise<Check> {
  try {
    return { name, ...(await look()) };
  } catch (e) {
    job.signal.throwIfAborted();
    const why =
      e instanceof Unread ? e.fault.message : e instanceof XinuError ? e.message : 'the look at it failed';
    return { name, ok: null, detail: why };
  }
}
type Verdict = Omit<Check, 'name'>;
const GOOD: Verdict = { ok: true };

async function checkBlackout(job: JobWork<'pdf.redact'>, next: string): Promise<Check[]> {
  const [input] = job.inputs;
  if (input === undefined) return [];
  const targets = targetsIn(job.options.targets);
  const gone = job.options.targets.flatMap((g) => ('text' in g ? [g.text] : []));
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
  if (count.ok !== true) return [count];
  // With its fields and its comments, which `words` has and the text of a page has not.
  const texts = mac.map((p) => `${p.text}\n${p.words.map((w) => w.text).join(' ')}`);
  const under = places.flatMap(({ page, area: a }) => {
    const isThere = mac[page - 1]?.words.some(({ area: w }) => {
      const [x, y] = w === undefined ? [-1, -1] : [(w.left + w.right) / 2, (w.top + w.bottom) / 2];
      return x > a.left && x < a.right && y > a.top && y < a.bottom;
    });
    return isThere === true ? [page] : [];
  });
  const checks = [
    count,
    await tried(job, LEFT, () => leftIn(job, next, texts, targets)),
    await tried(job, BESIDE, async () => {
      const { hidden, unclear } = await job.beside(next, gone);
      if (hidden.length > 0) return { ok: false, detail: hidden.join('; ') };
      return unclear.length > 0 ? { ok: null, detail: unclear.join('; ') } : GOOD;
    }),
    await tried(job, UNDER, async () => {
      const unsure = await job.laid(next, mac.length);
      if (unsure.length === 0) return GOOD;
      const some = unsure.slice(0, 5).map(({ page, why }) => `page ${page}: ${why}`);
      return { ok: null, detail: some.join('; ') };
    }),
  ];
  if (targets.length > 0) checks.push(await tried(job, PICTURES, () => insideOf(job, next, targets)));
  const drawn = drawnPages(job, { source: input.file, next, pages: mac.length, places, under });
  // Both come from the same pictures of the pages.
  checks.push(
    ...(places.length === 0 ? [] : [await tried(job, BLACK, async () => (await drawn).black)]),
    await tried(job, REST, async () => (await drawn).rest),
  );
  return checks;
}

/** What a program reads off each picture of the file alone. On its page a box may lie over it. */
async function insideOf(
  job: Pick<JobWork, 'docs' | 'folder' | 'picturesOf'>,
  next: string,
  targets: readonly Target[],
): Promise<Verdict> {
  const { file, count } = await job.picturesOf(next);
  const seen = await seenOn(job, file, [...Array(count).keys()]);
  const isLeft = seen.some(({ lines }) => inLines(lines, targets).count > 0);
  return isLeft ? { ok: false, detail: 'it can still be read in a picture of the file' } : GOOD;
}

/** Dots an inch at which a page is held against its source. */
const DPI = 150;
/** Pages of both files that one step draws. */
const AT_ONCE = 5;
async function drawnPages(
  job: Pick<JobWork, 'docs' | 'signal'>,
  o: { source: string; next: string; pages: number; places: readonly Place[]; under: readonly number[] },
): Promise<{ black: Verdict; rest: Verdict }> {
  const [black, rest] = [new Set(o.under), new Set<number>()];
  for (let from = 1; from <= o.pages; from += AT_ONCE) {
    const some = Array.from({ length: Math.min(AT_ONCE, o.pages - from + 1) }, (_, i) => from + i);
    const pages = some.flatMap((page) => [0, 1].map((file) => ({ file, page })));
    const says: Says = (done) =>
      `Checking page ${Math.min(from + Math.floor(done / 2), o.pages)} of ${o.pages}`;
    const files = [o.source, o.next];
    const folder = await job.docs(says, { op: 'render', files, pages, dpi: DPI, form: 'raw' });
    const drawn = await drawnIn(folder, pages.length);
    for (const [i, page] of some.entries()) {
      job.signal.throwIfAborted();
      await othersFirst();
      const [was, now] = [drawn[2 * i], drawn[2 * i + 1]];
      const areas = o.places.filter((p) => p.page === page).map(areaOf);
      if (areas.length > 0 && (now === undefined || !(await isBlack(now, areas)))) black.add(page);
      if (was === undefined || now === undefined || !(await isBlackedOut(was, now, areas))) rest.add(page);
    }
    await rm(folder, { recursive: true, force: true });
  }
  const said = (pages: ReadonlySet<number>, what: (pages: string) => string): Verdict => {
    const all = [...pages].sort((a, b) => a - b);
    return all.length === 0 ? GOOD : { ok: false, detail: what(named(all)) };
  };
  return {
    black: said(black, (on) => `on ${on} a marked place is not black, or has words under it`),
    rest: said(rest, (which) => `${which} differ from the source beside what is black`),
  };
}
