import { rm } from 'node:fs/promises';
import type { Area } from '../../documents/pdf/words.ts';
import { drawnIn, isSame } from '../picture.ts';
import type { JobWork, Says } from '../types.ts';

/** A page of one file and the page of another one that has to look the same. Pages from 1. */
export interface Pair {
  was: { file: string; page: number; turn?: number };
  now: { file: string; page: number };
  apart?: readonly Area[];
}
/** Pairs that one step draws. The pictures of a long file would fill the disk, so each lot goes when it was looked at. */
const AT_ONCE = 40;

/** The places in `pairs`, from 0, whose two pages do not look the same. */
export async function unlike(
  job: Pick<JobWork, 'docs' | 'signal'>,
  pairs: readonly Pair[],
): Promise<number[]> {
  const files = [...new Set(pairs.flatMap((p) => [p.was.file, p.now.file]))];
  const at = (o: Pair['was']): { file: number; page: number; turn?: number } => ({
    ...{ file: files.indexOf(o.file), page: o.page },
    ...(o.turn === undefined || o.turn === 0 ? {} : { turn: o.turn }),
  });
  const out: number[] = [];
  for (let from = 0; from < pairs.length; from += AT_ONCE) {
    const some = pairs.slice(from, from + AT_ONCE);
    // Two pictures are drawn for each page.
    const says: Says = (done) =>
      `Checking page ${Math.min(from + Math.floor(done / 2) + 1, pairs.length)} of ${pairs.length}`;
    const pages = some.flatMap((p) => [at(p.was), at(p.now)]);
    const folder = await job.docs(says, { op: 'render', files, pages, dpi: 72, form: 'raw' });
    const drawn = await drawnIn(folder, pages.length);
    for (const [i, { apart }] of some.entries()) {
      job.signal.throwIfAborted();
      const [was, now] = [drawn[2 * i], drawn[2 * i + 1]];
      if (was === undefined || now === undefined || !(await isSame(was, now, apart))) out.push(from + i);
    }
    await rm(folder, { recursive: true, force: true });
  }
  return out;
}
