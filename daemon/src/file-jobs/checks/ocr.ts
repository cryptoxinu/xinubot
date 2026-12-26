import type { WordsOnPage } from '../../documents/pdf/words.ts';
import type { Check, JobWork } from '../types.ts';
import { checked } from './pages.ts';
import { unlike } from './pictures.ts';
import { type MacPage, dense, macPages, named } from './reading.ts';

/** Holds a scan with its new words against the old one (rule 16): it looks the same, and nothing but words came in. */
export async function checkOcr(
  job: Pick<JobWork, 'docs' | 'signal'>,
  o: {
    source: string;
    next: string;
    was: { own: readonly string[]; mac: readonly MacPage[] };
    /** The pages that had no words, from 0, with what was found on each. */
    pages: readonly WordsOnPage[];
    /** What the checker of the documents has found wrong. */
    problem: string | null;
  },
): Promise<Check[]> {
  const { source, next, was, pages, problem } = o;
  const added: Check = {
    ...{ name: 'only words added', ok: problem === null },
    ...(problem === null ? {} : { detail: problem }),
  };
  const now = await macPages(job, next, 'Reading the new file');
  const count: Check = {
    ...{ name: 'page count', ok: now.length === was.mac.length && now.length === was.own.length },
    detail: `${now.length} of ${was.own.length}`,
  };
  const LEFT = ['words that were there', 'pictures', 'every page has words'];
  if (count.ok !== true)
    return [added, count, ...LEFT.map((name) => ({ name, ok: null, detail: 'the pages do not match' }))];
  const given = new Map(pages.map((p) => [p.page, p.lines]));
  const changed = was.mac.flatMap(({ text }, i) => (given.has(i) || text === now[i]?.text ? [] : [i + 1]));
  const pairs = now.map((_, i) => ({ was: { file: source, page: i + 1 }, now: { file: next, page: i + 1 } }));
  const pictures = (await unlike(job, pairs)).map((i) => i + 1);
  // A page on which nothing was found is said in the result, and one whose words did not arrive is a fault.
  const without = [...given].flatMap(([i, lines]) => {
    const all = dense(now[i]?.text ?? '');
    return lines.every((l) => all.includes(dense(l.text))) ? [] : [i + 1];
  });
  return [
    ...[added, count, checked('words that were there', changed), checked('pictures', pictures)],
    without.length === 0
      ? { name: 'every page has words', ok: true }
      : { name: 'every page has words', ok: false, detail: `${named(without)} lack words that were found` },
  ];
}
