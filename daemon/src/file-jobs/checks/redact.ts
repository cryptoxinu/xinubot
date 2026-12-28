import { rm } from 'node:fs/promises';
import type { Area } from '../../documents/pdf/words.ts';
import { othersFirst } from '../../clock.ts';
import { drawnIn, isBlack, isSame } from '../picture.ts';
import type { Check, JobWork, Place, Says } from '../types.ts';
import { census } from './census.ts';
import { inLines, isIn } from './places.ts';
import { macPages, named, seenOn } from './reading.ts';
import { type Target, hitsIn } from '../../documents/pdf/targets.ts';

/** Outside the places so much of the dots may differ (rule 24). */
const EQUAL = 0.01;
/** Pages of both files that one step draws. A page takes 25 MB in memory at this size. */
const AT_ONCE = 5;

export const areaOf = ({ area: a }: Pick<Place, 'area'>): Area => [a.left, a.top, a.right, a.bottom];
const NEW = 'only new pages';
const COUNT = 'page count';
const LEFT = 'nothing left over';
const BLACK = 'every place is black';
const REST = 'the rest looks the same';
export const REDACT_CHECKS = [NEW, COUNT, LEFT, BLACK, REST] as const;

export interface Painted {
  /** The file that was copied in. */
  source: string;
  /** Dots an inch at which its pages were painted, and at which they are held against the old ones. */
  dpi: number;
  /** The new one, and its bytes before words were put behind its pictures. */
  next: string;
  bare: Buffer;
  pages: number;
  places: readonly Place[];
  targets: readonly Target[];
  /** What the owner took off the list. There a target may still be read. */
  spared: readonly Place[];
  /** What the checker of the documents found wrong with those words. Undefined: there are none. */
  words?: { problem: string | null; bytes: Buffer };
}

/** Holds a blacked-out file against its source and the list (rule 24). It is given nothing of what the painter says. */
export async function checkRedacted(
  job: Pick<JobWork, 'docs' | 'signal' | 'folder' | 'textsOf'>,
  o: Painted,
): Promise<Check[]> {
  const { source, next, bare, pages, places, targets, spared, words, dpi } = o;
  const inside = await census(bare);
  const wrong = [...inside.residues];
  if (inside.pictures !== inside.pages) wrong.push('its pages are not one picture each');
  if (words !== undefined) {
    if (words.problem !== null) wrong.push(words.problem);
    if (!words.bytes.subarray(0, bare.length).equals(bare))
      wrong.push('the pages were changed with the words');
  }
  const only: Check =
    wrong.length === 0
      ? { name: NEW, ok: true }
      : { name: NEW, ok: false, detail: wrong.slice(0, 5).join('; ') };
  const mac = await macPages(job, next, 'Reading the new file');
  const count: Check = {
    ...{ name: COUNT, ok: mac.length === pages && inside.pages === pages },
    detail: `${mac.length} of ${pages}`,
  };
  if (count.ok !== true)
    return [
      only,
      count,
      ...[LEFT, BLACK, REST].map((name) => ({ name, ok: null, detail: 'the pages do not match' })),
    ];
  const left = await leftIn(
    job,
    next,
    mac.map((p) => p.text),
    targets,
    spared,
  );
  const { black, rest } = await unlikeIn(job, { source, next, pages, places, dpi });
  return [
    ...[only, count, left],
    black.length === 0
      ? { name: BLACK, ok: true }
      : { name: BLACK, ok: false, detail: `on ${named(black)} a place is not black` },
    rest.length === 0
      ? { name: REST, ok: true }
      : { name: REST, ok: false, detail: `${named(rest)} differ from the source outside the places` },
  ];
}

/** Whether a target stands in the text of either reader, or can be read off a page. */
export async function leftIn(
  job: Pick<JobWork, 'docs' | 'folder' | 'textsOf'>,
  file: string,
  mac: readonly string[],
  targets: readonly Target[],
  spared: readonly Place[] = [],
): Promise<Check> {
  if (targets.length === 0) return { name: LEFT, ok: true };
  const own = await job.textsOf(file);
  const seen = await seenOn(job, file, [...mac.keys()]);
  const pages: number[] = [];
  for (const [i, text] of mac.entries()) {
    // A page may hold a megabyte of words.
    await othersFirst();
    const may = spared.flatMap((p) => (p.page === i + 1 ? [p.area] : []));
    const lines = inLines(seen[i]?.lines ?? [], targets);
    const isElsewhere = lines.areas.some((area) => !isIn(area, may));
    // Words behind a picture have no place here, so they are counted: no more of them than the owner has left.
    const most = may.length === 0 ? 0 : Math.max(may.length, lines.count);
    const isLeft =
      isElsewhere ||
      lines.count > most ||
      [text, own[i] ?? ''].some(
        (x) => hitsIn(x, targets).length > most || hitsIn(x, targets, true).length > most,
      );
    if (isLeft) pages.push(i + 1);
  }
  return pages.length === 0
    ? { name: LEFT, ok: true }
    : { name: LEFT, ok: false, detail: `it can still be read on ${named(pages)}` };
}

async function unlikeIn(
  job: Pick<JobWork, 'docs' | 'signal'>,
  o: Pick<Painted, 'source' | 'next' | 'pages' | 'places' | 'dpi'>,
): Promise<{ black: number[]; rest: number[] }> {
  const out = { black: [] as number[], rest: [] as number[] };
  const files = [o.source, o.next];
  for (let from = 1; from <= o.pages; from += AT_ONCE) {
    const some = Array.from({ length: Math.min(AT_ONCE, o.pages - from + 1) }, (_, i) => from + i);
    const says: Says = (done) =>
      `Checking page ${Math.min(from + Math.floor(done / 2), o.pages)} of ${o.pages}`;
    const pages = some.flatMap((page) => [0, 1].map((file) => ({ file, page })));
    const folder = await job.docs(says, { op: 'render', files, pages, dpi: o.dpi, form: 'raw' });
    const drawn = await drawnIn(folder, pages.length);
    for (const [i, page] of some.entries()) {
      job.signal.throwIfAborted();
      await othersFirst();
      const [was, now] = [drawn[2 * i], drawn[2 * i + 1]];
      const areas = o.places.filter((p) => p.page === page).map(areaOf);
      if (now === undefined || !(await isBlack(now, areas))) out.black.push(page);
      if (was === undefined || now === undefined || !(await isSame(was, now, areas, EQUAL)))
        out.rest.push(page);
    }
    await rm(folder, { recursive: true, force: true });
  }
  return out;
}
