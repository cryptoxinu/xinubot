import type { Check, JobWork } from '../types.ts';
import { named } from './reading.ts';

const OPENS = 'it opens';
const ORDER = 'every number in its order';
export const DRAFT_CHECKS = [OPENS, ORDER] as const;

/** The numbers of a text in their order, each with the marks between its figures. */
export const numbersIn = (text: string): string[] =>
  text.normalize('NFKC').match(/\p{Nd}+(?:[.,:/'’-]\p{Nd}+)*/gu) ?? [];
/** A cell with a number is shown with marks between its thousands, and the page may have none. */
const isNumber = (was: string, now: string): boolean => was === now || was === now.replaceAll(',', '');

/**
 * The pages from 1 of which a number is missing in the new text, or stands before one that was in front of it (rule 27).
 * `all`: a number that no page has is a fault of the last page.
 */
export function pagesWithout(pages: readonly string[], next: string): number[] {
  const now = numbersIn(next);
  const wrong: number[] = [];
  let at = 0;
  for (const [i, page] of pages.entries()) {
    let from = at;
    const isWhole = numbersIn(page).every((n) => {
      const found = now.findIndex((x, k) => k >= from && isNumber(n, x));
      if (found < 0) return false;
      from = found + 1;
      return true;
    });
    if (isWhole) at = from;
    else wrong.push(i + 1);
  }
  return wrong;
}

/** Reads a draft back with the reader of the documents, and holds its numbers against those of the pages. */
export async function checkDraft(
  job: Pick<JobWork, 'textsOf'>,
  next: string,
  pages: readonly string[],
): Promise<Check[]> {
  const parts = await job.textsOf(next);
  const wrong = pagesWithout(pages, parts.join('\n'));
  return [
    { name: OPENS, ok: parts.length > 0 },
    wrong.length === 0
      ? { name: ORDER, ok: true }
      : { name: ORDER, ok: false, detail: `${named(wrong)} lost a number, or its order` },
  ];
}
