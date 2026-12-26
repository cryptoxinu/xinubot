import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { JobWork, Says } from '../types.ts';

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
  const { pages } = JSON.parse(await readFile(join(folder, 'read.json'), 'utf8')) as { pages?: unknown };
  if (!Array.isArray(pages) || !pages.every(isPage))
    throw new XinuError('tool_failed', 'the Mac read the file in another form');
  return pages;
}

/** Two readers set spaces and lines apart in ways of their own, so words are held against words without them. */
export const dense = (text: string): string => text.normalize('NFKC').replaceAll(/\s+/g, '');
/** Pages from 1, in words. */
export const named = (pages: readonly number[]): string => {
  const first = pages.slice(0, 10).join(', ');
  const rest = pages.length > 10 ? ` and ${pages.length - 10} more` : '';
  return `page${pages.length === 1 ? '' : 's'} ${first}${rest}`;
};
