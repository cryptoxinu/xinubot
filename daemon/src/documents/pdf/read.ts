import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DocFault, LIMITS, broken } from '../limits.ts';
import type { Doc, Unit } from '../text.ts';

/** The part of `pdfjs-dist` that is used here. It is loaded only for a PDF, as it is large. */
interface Item {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}
interface Page {
  view: number[];
  userUnit: number;
  getTextContent(o: { disableNormalization: boolean }): Promise<{ items: (Item | { type: string })[] }>;
  cleanup(): boolean;
}
interface Bookmark {
  title: string;
  dest: string | unknown[] | null;
  items: Bookmark[];
}
interface Pdf {
  numPages: number;
  getPage(n: number): Promise<Page>;
  getOutline(): Promise<Bookmark[] | null>;
  getDestination(name: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
  isPureXfa: boolean;
}
interface Library {
  getDocument(o: object): { promise: Promise<Pdf> };
}

/** Drawing is never asked for, and without these two names the library looks for a native module and complains. */
class Nothing {}

/** How the letters of some scripts are numbered. The folder lies beside the bundle, and in the package else. */
function charMaps(): string {
  const beside = join(import.meta.dirname, 'cmaps');
  if (existsSync(beside)) return `${beside}/`;
  return `${join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'cmaps')}/`;
}

async function load(): Promise<Library> {
  const all = globalThis as Record<string, unknown>;
  all['DOMMatrix'] ??= Nothing;
  all['Path2D'] ??= Nothing;
  all['ImageData'] ??= Nothing;
  // With the worker in the same process nothing is fetched and no thread is started.
  // @ts-expect-error The worker has no types. It is only handed on.
  all['pdfjsWorker'] ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return await import('pdfjs-dist/legacy/build/pdf.mjs');
}

const MAX_BOOKMARKS = 500;
/** Signs that a font shows and that stand for no letter: what is copied out of such a file is no text. */
const NO_LETTERS = /[\p{Co}\p{Cc}\ufffd]/gu;

/** The lines of a page. A wide gap in a line, as between the columns of a table, becomes a tab. */
function linesOf(items: readonly (Item | { type: string })[]): string {
  let [text, line] = ['', ''];
  let last: { x: number; y: number; height: number } | null = null;
  const end = (): void => {
    if (line.trim() !== '') text += `${line.trimEnd()}\n`;
    line = '';
  };
  for (const item of items) {
    if (!('str' in item)) continue;
    const [, , , , x = 0, y = 0] = item.transform;
    const height: number = item.height || last?.height || 10;
    if (last !== null && item.str !== '') {
      const gap = x - last.x;
      if (Math.abs(y - last.y) > height * 0.5 || gap < -height * 2) end();
      else if (gap > height * 1.5 && line !== '') line = `${line.trimEnd()}\t`;
      else if (gap > height * 0.15 && line !== '' && !/\s$/.test(line) && !/^\s/.test(item.str)) line += ' ';
    }
    line += item.str.trim() === '' && item.width > height * 1.5 ? '\t' : item.str;
    if (item.str !== '') last = { x: x + item.width, y, height };
    if (item.hasEOL) {
      end();
      last = null;
    }
    if (text.length > LIMITS.text)
      throw new DocFault('too_large', 'one page of the file holds more than 1 MB of text');
  }
  end();
  return text.replaceAll(/\t+/g, '\t').trim();
}

const named = (e: unknown): string => (e instanceof Error ? e.name : '');

export async function openPdf(bytes: Buffer): Promise<Doc> {
  const library = await load();
  let pdf: Pdf;
  try {
    pdf = await library.getDocument({
      data: new Uint8Array(bytes),
      ...{
        verbosity: 0,
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
        cMapUrl: charMaps(),
        cMapPacked: true,
        stopAtErrors: false,
      },
      ...{
        enableXfa: false,
        useWorkerFetch: false,
        isOffscreenCanvasSupported: false,
        disableAutoFetch: true,
      },
    }).promise;
  } catch (e) {
    if (named(e) === 'PasswordException')
      throw new DocFault(
        'unsupported',
        'the file is protected with a password. Ask for a copy saved without one',
      );
    throw broken('it is no sound PDF');
  }
  const [read, garbled] = [new Map<number, Unit>(), new Set<number>()];
  const notes: string[] = pdf.isPureXfa
    ? ['The file is a form of the old kind (XFA). Its fields are not read.']
    : [];
  const unit = async (i: number): Promise<Unit> => {
    const known = read.get(i);
    if (known !== undefined) return known;
    const at = `page ${i + 1}`;
    let text = '';
    try {
      const page = await pdf.getPage(i + 1);
      const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
      if (Math.abs((right - left) * (top - bottom)) * page.userUnit ** 2 > LIMITS.pagePixels)
        throw new DocFault('too_large', `${at} is larger than ${LIMITS.pagePixels / 1_000_000} megapixels`);
      text = linesOf((await page.getTextContent({ disableNormalization: false })).items);
      page.cleanup();
    } catch (e) {
      if (e instanceof DocFault) throw e;
      if (!notes.some((n) => n.startsWith('Damaged')))
        notes.push(`Damaged pages could not be read, the first is ${at}.`);
    }
    const dense = text.replaceAll(/\s/g, '');
    const signs = dense.match(NO_LETTERS)?.length ?? 0;
    if (signs > 0 && signs * 10 >= dense.length) {
      garbled.add(i + 1);
      text = '';
      if (garbled.size === 1)
        notes.push(`The font of ${at} does not say which letters it shows, so its text cannot be read.`);
    }
    const made = { at, text };
    read.set(i, made);
    return made;
  };
  return {
    ...{ kind: 'pdf', count: pdf.numPages, numbered: 'page', unit, comments: [], notes },
    outline: () => bookmarks(pdf),
  };
}

/** The file's own table of contents, with the page to which each line leads. */
async function bookmarks(pdf: Pdf): Promise<Unit[]> {
  const units: Unit[] = [];
  const add = async (items: readonly Bookmark[], level: number): Promise<void> => {
    for (const b of items) {
      if (units.length >= MAX_BOOKMARKS) return;
      const dest = typeof b.dest === 'string' ? await pdf.getDestination(b.dest) : b.dest;
      const [ref] = dest ?? [];
      const n =
        typeof ref === 'number' ? ref : ref == null ? null : await pdf.getPageIndex(ref).catch(() => null);
      units.push({ at: n === null ? '?' : `page ${n + 1}`, level: Math.min(level, 9), text: b.title.trim() });
      await add(b.items, level + 1);
    }
  };
  try {
    await add((await pdf.getOutline()) ?? [], 1);
  } catch {
    // A broken table of contents takes nothing away from the pages.
    return units;
  }
  return units;
}
