import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { othersFirst } from '../../clock.ts';
import { Unread } from '../../documents/parser-process.ts';
import { type Target, hitsIn, targetOf } from '../../documents/pdf/targets.ts';
import type { WordsOnPage } from '../../documents/pdf/words.ts';
import { XinuError } from '../../errors.ts';
import { inLines, inWords, together } from '../checks/places.ts';
import { linesIn, macWords, named, seenOn } from '../checks/reading.ts';
import { type Painted, checkRedacted } from '../checks/redact.ts';
import { MOST, readIn, sha256Of } from '../folder.ts';
import { type Found, type Gone, type JobWork, type Made, type Place, counting } from '../types.ts';
import { stem } from './pages.ts';

const NEXT = 'made';
/** Dots of the longer side of the pages that the owner looks at. */
const EDGE = 1400;
/**
 * Dots an inch of the painted pages, the best first. A file with fewer is made only where one with more would be too large.
 * Below the last nobody likes to read a page.
 */
const [BEST, LOWEST] = [300, 150];
const DPIS = [BEST, 200, LOWEST];
/** Pages that one step draws or reads. */
const AT_ONCE = 20;
export const MOST_PLACES = 500;
/** What `rebuild` calls its new file. */
export const REBUILT = 'rebuilt.pdf';

export const targetsIn = (all: readonly Gone[]): Target[] =>
  all.flatMap((g) => ('text' in g ? [targetOf(g.text)] : []));

/** Blacks out what nobody else may see. Without the word of the owner on the list it only looks for the places (rule 21). */
export function redact(job: JobWork<'pdf.redact'>): Promise<Made | Found> {
  return job.agreed === undefined ? find(job) : paint(job, job.agreed);
}

async function find(job: JobWork<'pdf.redact'>): Promise<Found> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const { targets: given } = job.options;
  const targets = targetsIn(given);
  const own = await job.texts(input);
  if (await job.isSigned(input))
    throw new XinuError(
      'conflict',
      'the file is signed digitally, and pages that were blacked out are no longer what was signed. Ask for a copy without the signature',
    );
  const asked = given.flatMap((g): Place[] => {
    if ('text' in g) return [];
    if (g.page > own.length)
      throw new XinuError(
        'invalid_argument',
        `the file has ${own.length} pages, and none with the number ${g.page}`,
      );
    const [left, top, right, bottom] = g.rect;
    return [{ page: g.page, area: { left, top, right, bottom }, by: 'owner' }];
  });
  const mac = await macWords(job, input.file, 'Reading the pages');
  if (mac.length !== own.length)
    throw new XinuError('tool_failed', 'two readers count other pages in this file');
  const seen = targets.length === 0 ? [] : await seenOn(job, input.file, [...own.keys()]);
  const places: Place[] = [...asked];
  const look: number[] = [];
  for (const [i, text] of own.entries()) {
    await othersFirst();
    const page = i + 1;
    const words = inWords(mac[i]?.words ?? [], targets);
    const lines = inLines(seen[i]?.lines ?? [], targets);
    places.push(...words.areas.map((area) => ({ page, area, by: 'text' as const })));
    places.push(...lines.areas.map((area) => ({ page, area, by: 'picture' as const })));
    const known = Math.max(
      hitsIn(text, targets).length,
      hitsIn(mac[i]?.text ?? '', targets).length,
      words.count,
    );
    if (known > Math.max(words.located, lines.located)) look.push(page);
  }
  const all = together(places);
  if (all.length > MOST_PLACES)
    throw new XinuError(
      'too_large',
      `it stands in more than ${MOST_PLACES} places. Ask for fewer pages at once, or for less`,
    );
  const { drawn, bytes } = await pictures(job, input.file, mac);
  // Said now, and not after the owner has looked at each place.
  if (bytes > MOST) throw tooLarge();
  return { places: all, look, drawn };
}
const tooLarge = (): XinuError =>
  new XinuError(
    'too_large',
    `each page becomes a picture, and together they would be larger than ${MOST / 1024 / 1024} MB. Ask for fewer pages at once`,
  );

/**
 * A picture of each page, on which the owner sees the places. `bytes`: what the pages would take at the lowest number of dots,
 * by what these take, which are packed the same way.
 */
async function pictures(
  job: Pick<JobWork, 'docs' | 'folder'>,
  file: string,
  sizes: readonly { width: number; height: number }[],
): Promise<{ drawn: Found['drawn']; bytes: number }> {
  const out: Found['drawn'] = [];
  const count = sizes.length;
  let bytes = 0;
  for (let from = 0; from < count; from += AT_ONCE) {
    const some = Array.from({ length: Math.min(AT_ONCE, count - from) }, (_, i) => from + i);
    const folder = await job.docs(counting('Drawing page', count, from), {
      ...{ op: 'render', files: [file], edge: EDGE, form: 'png' },
      pages: some.map((n) => ({ file: 0, page: n + 1 })),
    });
    const step = folder.slice(job.folder.length + 1);
    for (const i of some.keys()) {
      const name = join(step, `p-${i + 1}.png`);
      const png = await readIn(job.folder, name);
      out.push({ file: name, sha256: sha256Of(png) });
      const { width, height } = sizes[from + i] ?? { width: 0, height: 0 };
      bytes += png.length * ((Math.max(width, height) * LOWEST) / 72 / EDGE) ** 2;
    }
  }
  return { drawn: out, bytes };
}

async function paint(job: JobWork<'pdf.redact'>, places: readonly Place[]): Promise<Made> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const targets = targetsIn(job.options.targets);
  const pages = (await job.texts(input)).length;
  const { bare, bytes, words, notes, dpi } = await paintedAt(job, input.file, pages, places);
  const sha256 = await job.put(NEXT, bytes);
  const checks = await checkRedacted(job, {
    ...{ source: input.file, next: NEXT, bare, pages, places, targets, spared: job.spared ?? [], dpi },
    ...(words === undefined ? {} : { words: { problem: words.problem, bytes } }),
  });
  const note =
    dpi === BEST
      ? {}
      : { note: `Drawn at ${dpi} dots an inch, so that it stays under ${MOST / 1024 / 1024} MB` };
  return {
    files: [
      {
        ...{ name: nameOf(input.name, targets), file: NEXT, sha256, mediaType: 'application/pdf', pages },
        ...note,
      },
    ],
    checks,
    notes: [
      job.options.searchable === true
        ? 'Every page is a picture now. A program has read the words behind it off that picture, so single letters and numbers can be wrong.'
        : 'Every page is a picture now, so its text can no longer be selected or searched.',
      'Links, form fields, comments, bookmarks, attachments and signatures of the file can no longer be used. What was visible of them on a page still is, unless it was blacked out.',
      ...((job.spared ?? []).length === 0
        ? []
        : ['What you took off the list was not blacked out, so it can still be read there.']),
      ...notes,
    ],
  };
}

interface PaintedAt extends Pick<Painted, 'bare' | 'dpi'> {
  bytes: Buffer;
  words: { problem: string | null } | undefined;
  notes: string[];
}
/** The new file with as many dots as fit into the largest that anybody here reads back. */
async function paintedAt(
  job: JobWork<'pdf.redact'>,
  file: string,
  pages: number,
  places: readonly Place[],
): Promise<PaintedAt> {
  for (const dpi of DPIS)
    try {
      const drawn = await job.docs(counting('Blacking out page', pages), {
        ...{ op: 'rebuild', files: [file], dpi },
        pages: Array.from({ length: pages }, (_, i) => {
          const areas = places.filter((p) => p.page === i + 1).map((p) => p.area);
          return { file: 0, page: i + 1, ...(areas.length === 0 ? {} : { areas }) };
        }),
      });
      const step = drawn.slice(job.folder.length + 1);
      const bare = await readIn(job.folder, join(step, REBUILT));
      const [bytes, words, notes] =
        job.options.searchable === true ? await withWords(job, step, pages) : [bare, undefined, []];
      await rm(drawn, { recursive: true, force: true });
      return { bare, bytes, words, notes, dpi };
    } catch (e) {
      const { code } = e instanceof Unread ? e.fault : e instanceof XinuError ? e : { code: '' };
      job.signal.throwIfAborted();
      if (code !== 'too_large') throw e;
    }
  throw tooLarge();
}

/** Words that a program reads off the painted pictures, put behind them. Of the source it sees nothing. */
async function withWords(
  job: Pick<JobWork, 'docs' | 'folder' | 'write'>,
  step: string,
  pages: number,
): Promise<[Buffer, { problem: string | null } | undefined, string[]]> {
  const all: WordsOnPage[] = [];
  for (let from = 0; from < pages; from += AT_ONCE) {
    const some = Array.from({ length: Math.min(AT_ONCE, pages - from) }, (_, i) => from + i);
    const lines = await linesIn(
      job,
      some.map((n) => join(step, `p-${n + 1}.png`)),
      counting('Reading page', pages, from),
    );
    all.push(...some.map((page, i) => ({ page, lines: lines[i] ?? [] })));
  }
  const found = all.filter((p) => p.lines.length > 0);
  if (found.length === 0)
    return [
      await readIn(job.folder, join(step, REBUILT)),
      undefined,
      ['No words were found on its pages, so none can be searched.'],
    ];
  const made = await job.write({ op: 'words', pages: found }, join(step, REBUILT));
  const empty = all.flatMap((p) => (p.lines.length === 0 ? [p.page + 1] : []));
  return [
    made.bytes,
    { problem: made.problem },
    [...(empty.length === 0 ? [] : [`No words were found on ${named(empty)}.`]), ...made.notes],
  ];
}

/** A file is often called after the person whose name has to go. */
const nameOf = (name: string, targets: readonly Target[]): string =>
  hitsIn(stem(name), targets).length > 0 ? 'blacked out.pdf' : `${stem(name)} blacked out.pdf`;
