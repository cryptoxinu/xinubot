import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { WordsOnPage } from '../../documents/pdf/words.ts';
import { XinuError } from '../../errors.ts';
import { inLines, inWords, together } from '../checks/places.ts';
import { linesIn, macWords, named, seenOn } from '../checks/reading.ts';
import { DPI, checkRedacted } from '../checks/redact.ts';
import { type Target, hitsIn, targetOf } from '../checks/targets.ts';
import { readIn, sha256Of } from '../folder.ts';
import { type Found, type Gone, type JobWork, type Made, type Place, counting } from '../types.ts';
import { stem } from './pages.ts';

const NEXT = 'made';
/** Dots of the longer side of the pages that the owner looks at. */
const EDGE = 1400;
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
  return { places: all, look, drawn: await pictures(job, input.file, own.length) };
}

/** A picture of each page, on which the owner sees the places. */
async function pictures(
  job: Pick<JobWork, 'docs' | 'folder'>,
  file: string,
  count: number,
): Promise<Found['drawn']> {
  const out: Found['drawn'] = [];
  for (let from = 0; from < count; from += AT_ONCE) {
    const some = Array.from({ length: Math.min(AT_ONCE, count - from) }, (_, i) => from + i);
    const folder = await job.docs(counting('Drawing page', count, from), {
      ...{ op: 'render', files: [file], edge: EDGE, form: 'png' },
      pages: some.map((n) => ({ file: 0, page: n + 1 })),
    });
    const step = folder.slice(job.folder.length + 1);
    for (const i of some.keys()) {
      const name = join(step, `p-${i + 1}.png`);
      out.push({ file: name, sha256: sha256Of(await readIn(job.folder, name)) });
    }
  }
  return out;
}

async function paint(job: JobWork<'pdf.redact'>, places: readonly Place[]): Promise<Made> {
  const [input] = job.inputs;
  if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
  const targets = targetsIn(job.options.targets);
  const pages = (await job.texts(input)).length;
  const drawn = await job.docs(counting('Blacking out page', pages), {
    ...{ op: 'rebuild', files: [input.file], dpi: DPI },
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
  const sha256 = await job.put(NEXT, bytes);
  const checks = await checkRedacted(job, {
    ...{ source: input.file, next: NEXT, bare, pages, places, targets },
    ...(words === undefined ? {} : { words: { problem: words.problem, bytes } }),
  });
  return {
    files: [{ name: nameOf(input.name, targets), file: NEXT, sha256, mediaType: 'application/pdf', pages }],
    checks,
    notes: [
      job.options.searchable === true
        ? 'Every page is a picture now. A program has read the words behind it off that picture, so single letters and numbers can be wrong.'
        : 'Every page is a picture now, so its text can no longer be selected or searched.',
      'Links, form fields, comments, bookmarks, attachments and signatures of the file are not in it.',
      ...notes,
    ],
  };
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
