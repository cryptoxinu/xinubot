import { createHash } from 'node:crypto';
import type { Json } from '@xinu/proto';
import { textTokens } from '../prompt/estimate.ts';
import { DocFault, wrong } from './limits.ts';

export const tokensOf = (value: unknown): number => textTokens(JSON.stringify(value) ?? '');

/** How long one text of a cell may be in an answer. */
const MAX_CELL = 600;
export const short = (text: string, most = MAX_CELL): string =>
  text.length <= most ? text : `${text.slice(0, most)}… (${text.length - most} more characters)`;
/** The end of a text that `short` has cut, with the word at the cut. */
export const CUT = /\S*… \(\d+ more characters\)$/;

/**
 * Where a long answer goes on. It names the file by its bytes, so that nobody reads the second half of another file.
 * `part`: what the number counts.
 */
export const place = (tag: string, part: string, n: number | string): string =>
  `${tag.slice(0, 12)}:${part}:${n}`;
/** The tag for an answer that was read from two files, so that neither can change between two parts of it. */
export const tagOfBoth = (tag: string, second: string): string =>
  createHash('sha256').update(`${tag}:${second}`).digest('hex');
export function placeIn(after: string | undefined, tag: string, part: string): string | null {
  if (after === undefined) return null;
  const [file, own, n, ...more] = after.split(':');
  if (more.length > 0 || own === undefined || n === undefined)
    throw wrong('after is the text that next gave, unchanged');
  if (file !== tag.slice(0, 12))
    throw new DocFault(
      'conflict',
      'a file that this answer is read from has changed since its first part. Begin again without after',
    );
  return own === part ? n : null;
}
export function numberIn(after: string | undefined, tag: string, part: string): number {
  const n = Number(placeIn(after, tag, part) ?? 0);
  if (!Number.isInteger(n) || n < 0) throw wrong('after is the text that next gave, unchanged');
  return n;
}

/** As many of these as fit, each with its comma. */
export function fitting<T>(items: readonly T[], tokens: number): T[] {
  let [left, n] = [tokens, 0];
  for (const item of items) {
    left -= tokensOf(item) + 1;
    if (left < 0) break;
    n++;
  }
  return items.slice(0, n);
}

export type Answer = Json;
