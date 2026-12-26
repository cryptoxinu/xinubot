import type { Area } from '../../documents/pdf/words.ts';
import type { Check, JobWork } from '../types.ts';
import { dense, macPages, named } from './reading.ts';
import { unlike } from './pictures.ts';

/** Where a page of the new file comes from: a file of the job, its page from 1, and the turn that was asked for. */
export interface From {
  file: string;
  page: number;
  turn: number;
}

/**
 * Holds the new file against the pages that were asked for (rule 15), with the readers of the Mac, which share nothing with
 * the writer. `asked` comes from the request and the sources alone, and never from what the writer says of its work.
 */
export async function checkPages(
  job: Pick<JobWork, 'docs' | 'signal'>,
  next: string,
  asked: readonly From[],
  /** By the page of the new file, from 0: where the checker saw that a signature had to go. */
  gone: ReadonlyMap<number, readonly Area[]>,
): Promise<Check[]> {
  const now = await macPages(job, next, 'Reading the new file');
  const count: Check = {
    ...{ name: 'page count', ok: now.length === asked.length },
    detail: `${now.length} of ${asked.length}`,
  };
  if (count.ok !== true)
    return [
      count,
      ...['words', 'pictures'].map((name) => ({ name, ok: null, detail: 'the pages do not match' })),
    ];
  const sources = new Map<string, Awaited<ReturnType<typeof macPages>>>();
  for (const file of new Set(asked.map((a) => a.file)))
    sources.set(file, await macPages(job, file, 'Reading the pages'));
  // What went with a signature may have had words, and the other reader has looked at those.
  const words = asked.flatMap(({ file, page }, i) =>
    gone.has(i) || dense(sources.get(file)?.[page - 1]?.text ?? '\0') === dense(now[i]?.text ?? '')
      ? []
      : [i + 1],
  );
  const pairs = asked.map((was, i) => ({
    ...{ was, now: { file: next, page: i + 1 } },
    ...(gone.has(i) ? { apart: gone.get(i) ?? [] } : {}),
  }));
  const pictures = (await unlike(job, pairs)).map((i) => i + 1);
  return [count, checked('words', words), checked('pictures', pictures)];
}
/** Passed when no page is named. */
export const checked = (name: string, wrong: readonly number[]): Check =>
  wrong.length === 0
    ? { name, ok: true }
    : { name, ok: false, detail: `${named(wrong)} differ from the source` };
