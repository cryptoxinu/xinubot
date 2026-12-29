import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { changedLines } from '../../documents/changed-lines.ts';
import { align, likeness } from '../checks/compare.ts';
import { dense, macPages } from '../checks/reading.ts';
import { readIn, sha256Of } from '../folder.ts';
import { type Drawn, drawnIn, isSame } from '../picture.ts';
import { type Input, type JobWork, type Made, counting } from '../types.ts';

/** Pages that one step draws. */
const AT_ONCE = 80;
/** From here on two pages are two states of one, and not one page that went and another that came. */
const LIKE = 0.3;
/** What a report holds: a model reads it whole, and a long list of changes is told by its pages. */
const MOST = { pages: 40, lines: 12, line: 300, pictures: 4 } as const;
const EDGE = 1000;

interface Page {
  text: string;
  /** As both readers have it. */
  key: string;
  words: ReadonlySet<string>;
  drawn: Drawn;
}

async function pagesOf(
  job: JobWork<'pdf.compare'>,
  input: Input,
): Promise<{ pages: Page[]; isRead: boolean; isDrawn: boolean }> {
  const own = await job.texts(input);
  const mac = await macPages(job, input.file, 'Reading the pages');
  const drawn: Drawn[] = [];
  for (let from = 0; from < own.length; from += AT_ONCE) {
    const some = own.slice(from, from + AT_ONCE).map((_, i) => ({ file: 0, page: from + i + 1 }));
    const folder = await job.docs(counting('Looking at page', own.length, from), {
      ...{ op: 'render', files: [input.file], pages: some, dpi: 72, form: 'raw' },
    });
    drawn.push(...(await drawnIn(folder, some.length)));
  }
  const pages = own.flatMap((text, i): Page[] => {
    const [second, picture] = [mac[i]?.text ?? '', drawn[i]];
    if (picture === undefined) return [];
    const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    return [{ text, key: `${dense(text)}\0${dense(second)}`, words, drawn: picture }];
  });
  return { pages, isRead: mac.length === own.length, isDrawn: pages.length === own.length };
}

const cut = (lines: readonly string[]): string[] => [
  ...lines.slice(0, MOST.lines).map((l) => (l.length <= MOST.line ? l : `${l.slice(0, MOST.line)}…`)),
  ...(lines.length > MOST.lines ? [`and ${lines.length - MOST.lines} more lines`] : []),
];

/** What has changed between two versions of a file: pages that are new, gone or changed (rule 18). It makes no file. */
export async function compare(job: JobWork<'pdf.compare'>): Promise<Made> {
  const [older, newer] = job.inputs;
  if (older === undefined || newer === undefined)
    throw new XinuError('invalid_argument', 'two files are compared');
  const [a, b] = [await pagesOf(job, older), await pagesOf(job, newer)];
  const isBare = (p: Page): boolean => p.key === '\0';
  // Pages without words are held by what they show. Few files have many of them, and most differ in their first dots.
  const same = new Set<string>();
  for (const [i, p] of a.pages.entries())
    for (const [j, q] of b.pages.entries()) {
      if (!isBare(p) || !isBare(q)) continue;
      job.signal.throwIfAborted();
      if (p.drawn.bytes.equals(q.drawn.bytes) || (await isSame(p.drawn, q.drawn))) same.add(`${i} ${j}`);
    }
  const score = (i: number, j: number): number => {
    const [p, q] = [a.pages[i], b.pages[j]];
    if (p === undefined || q === undefined) return 0;
    if (isBare(p) && isBare(q)) return same.has(`${i} ${j}`) ? 2 : 0.1;
    if (p.key === q.key) return 2;
    const like = likeness(p.words, q.words);
    return like >= LIKE ? like : 0;
  };
  const added: number[] = [];
  const removed: number[] = [];
  const changed: (JsonObject & { was: number; now: number })[] = [];
  let unchanged = 0;
  for (const { was, now } of await align(a.pages.length, b.pages.length, score)) {
    if (was === undefined) added.push((now ?? 0) + 1);
    else if (now === undefined) removed.push(was + 1);
    else {
      job.signal.throwIfAborted();
      const [p, q] = [a.pages[was] as Page, b.pages[now] as Page];
      const isSameText = p.key === q.key;
      if (isSameText && (await isSame(p.drawn, q.drawn))) {
        unchanged += 1;
        continue;
      }
      const { gone, added: fresh } = changedLines(p.text, q.text);
      changed.push({
        ...{ was: was + 1, now: now + 1, how: isSameText ? 'look' : 'text' },
        ...(gone.length === 0 ? {} : { gone: cut(gone) }),
        ...(fresh.length === 0 ? {} : { new: cut(fresh) }),
      });
    }
  }
  const told = changed.slice(0, MOST.pages);
  const pictures = await picturesOf(job, [older, newer], told.slice(0, MOST.pictures));
  const report: JsonObject = {
    ...{ pages: { was: a.pages.length, now: b.pages.length }, unchanged, added, removed },
    changed: told.map((c, i) => ({
      ...c,
      ...(pictures[i] === undefined ? {} : { pictures: pictures[i].map((x) => x.sha256) }),
    })),
  };
  return {
    files: [],
    checks: [
      { name: 'every page read', ok: a.isRead && b.isRead },
      { name: 'every page drawn', ok: a.isDrawn && b.isDrawn },
    ],
    report,
    pictures: pictures.flat(),
    notes: [
      ...(changed.length > told.length
        ? [
            `Changed too: page ${changed
              .slice(told.length)
              .map((c) => c.now)
              .join(', ')} of the newer file.`,
          ]
        : []),
      ...(changed.length > MOST.pictures
        ? [
            `Pictures of the first ${MOST.pictures} changed pages are here. For others make them with pdf.to_images.`,
          ]
        : []),
    ],
  };
}

/** For each of these changes the older page and the newer one, as somebody sees them. */
async function picturesOf(
  job: JobWork<'pdf.compare'>,
  [older, newer]: [Input, Input],
  changes: readonly { was: number; now: number }[],
): Promise<{ file: string; sha256: string }[][]> {
  if (changes.length === 0) return [];
  const folder = await job.docs(counting('Drawing page', 2 * changes.length), {
    ...{ op: 'render', files: [older.file, newer.file], edge: EDGE, form: 'png' },
    pages: changes.flatMap((c) => [
      { file: 0, page: c.was },
      { file: 1, page: c.now },
    ]),
  });
  const step = folder.slice(job.folder.length + 1);
  const all: { file: string; sha256: string }[] = [];
  for (let n = 1; n <= 2 * changes.length; n++) {
    const file = `${step}/p-${n}.png`;
    all.push({ file, sha256: sha256Of(await readIn(job.folder, file)) });
  }
  return changes.map((_, i) => all.slice(2 * i, 2 * i + 2));
}
