import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PageArea } from '@xinu/proto';
import type { WordsLine, WordsOnPage } from '../../documents/pdf/words.ts';
import { XinuError } from '../../errors.ts';
import { readIn } from '../folder.ts';
import { type JobWork, type Says, counting } from '../types.ts';

/** A page as the framework of the Mac reads it. */
export interface MacPage {
  /** In points, as the page is seen. */
  width: number;
  height: number;
  text: string;
}

const isPage = (v: unknown): v is MacPage => {
  if (typeof v !== 'object' || v === null) return false;
  const { width, height, text } = v as Record<string, unknown>;
  return typeof width === 'number' && typeof height === 'number' && typeof text === 'string';
};
/** Every page of a file of the job, by the second reader. */
export async function macPages(job: Pick<JobWork, 'docs'>, file: string, says: Says): Promise<MacPage[]> {
  const folder = await job.docs(says, { op: 'read', files: [file] });
  const { pages } = JSON.parse((await readIn(folder, 'read.json')).toString('utf8')) as { pages?: unknown };
  if (!Array.isArray(pages) || !pages.every(isPage))
    throw new XinuError('tool_failed', 'the Mac read the file in another form');
  return pages;
}

/** A word of a page, a value in a field or a note on it. Without `area` nobody can tell where it stands. */
export interface MacWord {
  text: string;
  area?: PageArea;
}
const isArea = (v: unknown): v is PageArea =>
  typeof v === 'object' &&
  v !== null &&
  ['left', 'top', 'right', 'bottom'].every((k) => {
    const n = (v as Record<string, unknown>)[k];
    return typeof n === 'number' && n >= 0 && n <= 1;
  });
const isWord = (v: unknown): v is MacWord => {
  if (typeof v !== 'object' || v === null) return false;
  const { text, area } = v as Record<string, unknown>;
  return typeof text === 'string' && (area === undefined || isArea(area));
};
/** The words of every page with their places, by the second reader. */
export async function macWords(
  job: Pick<JobWork, 'docs'>,
  file: string,
  says: Says,
): Promise<(MacPage & { words: MacWord[] })[]> {
  const folder = await job.docs(says, { op: 'read', files: [file], places: true });
  const { pages } = JSON.parse((await readIn(folder, 'read.json')).toString('utf8')) as { pages?: unknown };
  const isWhole = (p: unknown): p is MacPage & { words: MacWord[] } => {
    if (!isPage(p)) return false;
    const { words } = p as { words?: unknown };
    return Array.isArray(words) && words.every(isWord);
  };
  if (!Array.isArray(pages) || !pages.every(isWhole))
    throw new XinuError('tool_failed', 'the Mac read the file in another form');
  return pages;
}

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

/** The lines that a program reads off pictures in the folder of the job, a list for each. */
export async function linesIn(
  job: Pick<JobWork, 'docs'>,
  files: string[],
  says: Says,
  languages?: string[],
): Promise<WordsLine[][]> {
  const read = await job.docs(says, {
    ...{ op: 'ocr', files },
    ...(languages === undefined ? {} : { languages }),
  });
  const lines = JSON.parse((await readIn(read, 'words.json')).toString('utf8')) as unknown;
  const isWhole =
    Array.isArray(lines) &&
    lines.length === files.length &&
    lines.every((l) => Array.isArray(l) && l.length <= MOST_LINES && l.every(isLine));
  if (!isWhole) throw new XinuError('tool_failed', 'the words of the pages came in another form');
  return (lines as WordsLine[][]).map((l) => l.filter((x) => dense(x.text) !== ''));
}
/** What a program reads off these pages, from 0, when they are drawn. */
export async function seenOn(
  job: Pick<JobWork, 'docs' | 'folder'>,
  file: string,
  all: readonly number[],
  languages?: string[],
): Promise<WordsOnPage[]> {
  const out: WordsOnPage[] = [];
  for (let from = 0; from < all.length; from += AT_ONCE) {
    const some = all.slice(from, from + AT_ONCE);
    const drawn = await job.docs(counting('Drawing page', all.length, from), {
      ...{ op: 'render', files: [file], dpi: DPI, form: 'png' },
      pages: some.map((n) => ({ file: 0, page: n + 1 })),
    });
    const step = drawn.slice(job.folder.length + 1);
    const names = some.map((_, i) => join(step, `p-${i + 1}.png`));
    const lines = await linesIn(job, names, counting('Reading page', all.length, from), languages);
    out.push(...some.map((page, i) => ({ page, lines: lines[i] ?? [] })));
    await rm(drawn, { recursive: true, force: true });
  }
  return out;
}

/** Two readers set spaces and lines apart in ways of their own, so words are held against words without them. */
export const dense = (text: string): string => text.normalize('NFKC').replaceAll(/\s+/g, '');
/** Pages from 1, in words. */
export const named = (pages: readonly number[]): string => {
  const first = pages.slice(0, 10).join(', ');
  const rest = pages.length > 10 ? ` and ${pages.length - 10} more` : '';
  return `page${pages.length === 1 ? '' : 's'} ${first}${rest}`;
};
