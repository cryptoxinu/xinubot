import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DocFault, LIMITS, broken, locked } from '../limits.ts';
import { short } from '../answer.ts';
import { type Face, fontFile } from '../make/fonts.ts';
import { listed, plural } from '../telling.ts';
import type { Doc, Unit } from '../text.ts';
import { type Annotation, type Item, type PageFields, withFields } from './fields.ts';
import { besideFields, fieldsOf } from './captions.ts';
import {
  type Doubt,
  type Judged,
  type Look,
  type PartOfPage,
  type PictureOf,
  hasToLook,
  judgePage,
} from './by-hand.ts';
import { printed } from './captions.ts';
import { type Dots, type Pen, dotsOf, drawPart } from './draw.ts';
import { textsInOlder } from './older.ts';
import { type PageMark, type Picture, type Rect, type StepNames, type Steps, marksOf } from './marks.ts';
import { Ground } from './near.ts';
import { type DrawnOver, drawnOver, typedIs } from './over.ts';
import { recognisedIn } from './words.ts';
import {
  type OwnersPlace,
  asksForSignature,
  bareDays,
  daysIn,
  isBeside,
  ownersFields,
  ownersPlaces,
} from './owners-fields.ts';

/** The part of `pdfjs-dist` that is used here. It is loaded only for a PDF, as it is large. */
interface Page {
  view: number[];
  userUnit: number;
  getTextContent(o: { disableNormalization: boolean }): Promise<{ items: (Item | { type: string })[] }>;
  getAnnotations(o: { intent: 'any' }): Promise<Annotation[]>;
  getOperatorList(o: { annotationMode: number }): Promise<Steps>;
  objs: Pictures;
  commonObjs: Pictures & { has(name: string): boolean; get(name: string): { path?: ArrayLike<number> } };
  cleanup(): boolean;
}
/** The pictures of a page by their names. Each is told once it is there, and null where it could not be read. */
interface Pictures {
  get(name: string, tell: (picture: Picture | null) => void): void;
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
  getMetadata(): Promise<{ info: { EncryptFilterName?: string | null; IsXFAPresent?: boolean } }>;
  /** Lets go of what several pages have shown. */
  cleanup(): Promise<unknown>;
}
interface Library {
  getDocument(o: object): { promise: Promise<Pdf>; destroy(): Promise<void> };
  OPS: StepNames;
}

/** The library itself never draws, and without these two names the library looks for a native module and complains. */
class Nothing {}

/**
 * How the letters of some scripts are numbered (`cmaps`), and the readers of pictures as scanners and fax machines write
 * them (`wasm`). The letters of the fonts that every viewer brings, for a picture of a place (`standard_fonts`). The folders lie beside the bundle, and in the package else.
 */
function folderOf(name: 'cmaps' | 'wasm' | 'standard_fonts'): string {
  const beside = join(import.meta.dirname, name);
  if (existsSync(beside)) return `${beside}/`;
  return `${join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), name)}/`;
}

/** The faces that the library takes for Helvetica and Arial. They come with no release of ours, so the ones of the Mac serve. */
const OF_THE_MAC: Readonly<Record<string, Face | undefined>> = {
  ...{ 'LiberationSans-Regular.ttf': 'regular', 'LiberationSans-Bold.ttf': 'bold' },
  ...{ 'LiberationSans-Italic.ttf': 'italic', 'LiberationSans-BoldItalic.ttf': 'both' },
};
/** Gives the library the files that it asks for by name, out of its own folders and of the Mac. */
class WithLetters {
  readonly #folders: Readonly<Record<string, string | undefined>>;
  constructor(folders: Readonly<Record<string, string | undefined>>) {
    this.#folders = folders;
  }
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const face = OF_THE_MAC[filename];
    return new Uint8Array(
      face === undefined ? await readFile(join(this.#folders[kind] ?? '', filename)) : fontFile(face),
    );
  }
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

/** What the library says of a page of which it could take only a part. It says so to the console and to nobody else. */
const DAMAGE =
  /flate|invalid stream|unterminated|ignoring (?:errors|xobject)|unable to decode|decompress|invalid \/pages/i;
/** Does the work, and says whether the library complained of damage. Nothing reaches the console, where the answer goes. */
async function heard<T>(work: () => Promise<T>): Promise<{ got: T; isDamaged: boolean }> {
  const { info, warn } = console;
  let isDamaged = false;
  const listen = (...all: unknown[]): void => {
    isDamaged ||= DAMAGE.test(String(all[0]));
  };
  [console.info, console.warn] = [listen, listen];
  try {
    return { got: await work(), isDamaged };
  } finally {
    [console.info, console.warn] = [info, warn];
  }
}

/** The lines of a page. A wide gap in a line, as between the columns of a table, becomes a tab. */
export function linesOf(items: readonly (Item | { type: string })[]): string {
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
      // A blank behind the word before a field ends no line.
      if (item.str.trim() === '' && gap < 0 && Math.abs(y - last.y) <= height * 0.5 && !item.hasEOL) continue;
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

/** `isToDraw`: with the letters of the fonts that a file only names. Nobody needs them to read it. */
async function opened(
  bytes: Buffer,
  isToDraw = false,
): Promise<{ got: Pdf; isDamaged: boolean; end: () => Promise<void> }> {
  const library = await load();
  try {
    const loading = library.getDocument({
      data: new Uint8Array(bytes),
      ...{
        // Everything is said, as damage is only a remark to the library. `heard` listens.
        verbosity: 5,
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
        cMapUrl: folderOf('cmaps'),
        wasmUrl: folderOf('wasm'),
        ...(isToDraw
          ? { BinaryDataFactory: WithLetters, standardFontDataUrl: folderOf('standard_fonts') }
          : {}),
        cMapPacked: true,
        stopAtErrors: false,
      },
      ...{
        enableXfa: false,
        useWorkerFetch: false,
        isOffscreenCanvasSupported: false,
        disableAutoFetch: true,
      },
    });
    const { got, isDamaged } = await heard(() => loading.promise);
    let older: Promise<ReadonlyMap<string, string>> | undefined;
    const askOlder = async (): Promise<ReadonlyMap<string, string>> => {
      const { info } = (await heard(() => got.getMetadata())).got;
      return info.IsXFAPresent === true ? textsInOlder(bytes) : new Map();
    };
    OLDER.set(got, () => (older ??= askOlder()));
    return { got, isDamaged, end: () => loading.destroy() };
  } catch (e) {
    if (named(e) === 'PasswordException') throw locked();
    throw broken('it is no sound PDF');
  }
}

/**
 * Refuses a file that is encrypted, also one that opens without a password: whoever made it has set what may be done with
 * it, and a new file would hold its pages without that.
 */
export async function requirePlain(bytes: Buffer): Promise<void> {
  const { got: pdf, end } = await opened(bytes);
  try {
    const { info } = (await heard(() => pdf.getMetadata())).got;
    if (info.EncryptFilterName != null)
      throw new DocFault(
        'unsupported',
        'the file is encrypted, and jobs on files take none that is. Ask for a copy saved without protection',
      );
  } finally {
    await end();
  }
}

/** A page for whoever has to know all that stands on it. */
async function pageOf(pdf: Pdf, n: number): Promise<Page> {
  try {
    return (await heard(() => pdf.getPage(n))).got;
  } catch {
    throw new DocFault(
      'invalid_file',
      `page ${n} of the PDF is damaged, so nobody can say what stands on it, and the file is only read and not changed. A new copy from whoever sent it may be whole`,
    );
  }
}

/** What the older description of an opened form (XFA) says of its texts. It is asked only where a text field holds something. */
const OLDER = new WeakMap<Pdf, () => Promise<ReadonlyMap<string, string>>>();
/** What lies over a page, each text field with what it holds itself. */
async function overOf(pdf: Pdf, page: Page): Promise<{ got: Annotation[]; isDamaged: boolean }> {
  const all = await heard(() => page.getAnnotations({ intent: 'any' }));
  const holds = (a: Annotation): boolean =>
    a.fieldType === 'Tx' && a.fieldName != null && typeof a.fieldValue === 'string' && a.fieldValue !== '';
  if (!all.got.some(holds)) return all;
  const older = await OLDER.get(pdf)?.();
  const got = all.got.map((a) => {
    const text = holds(a) ? older?.get(a.fieldName ?? '') : undefined;
    return text === undefined ? a : { ...a, fieldValue: text };
  });
  return { ...all, got };
}

/** What stands in each field of a form, by its name. A box is `yes` or `no`. */
export async function valuesIn(bytes: Buffer): Promise<Map<string, string>> {
  const { got: pdf } = await opened(bytes);
  const values = new Map<string, string>();
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pageOf(pdf, n);
    for (const a of (await overOf(pdf, page)).got) {
      if (a.subtype !== 'Widget' || a.fieldName == null || a.pushButton === true) continue;
      const { fieldValue: v } = a;
      if (a.checkBox === true) values.set(a.fieldName, v != null && v === a.exportValue ? 'yes' : 'no');
      else if (Array.isArray(v)) values.set(a.fieldName, v.filter((x) => typeof x === 'string').join(', '));
      else
        values.set(a.fieldName, typeof v === 'string' && !(a.radioButton === true && v === 'Off') ? v : '');
    }
    page.cleanup();
  }
  return values;
}

/** What the pictures of these fields show, each one, by the name of the field. */
function addPictures(all: Map<string, string[]>, over: readonly Annotation[]): void {
  for (const a of over)
    if (a.subtype === 'Widget' && a.fieldType === 'Tx' && a.fieldName != null && a.textContent !== undefined)
      all.set(a.fieldName, [...(all.get(a.fieldName) ?? []), a.textContent.join(' ')]);
}
export async function picturesIn(bytes: Buffer): Promise<Map<string, string[]>> {
  const { got: pdf } = await opened(bytes);
  const all = new Map<string, string[]>();
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pageOf(pdf, n);
    addPictures(all, (await heard(() => page.getAnnotations({ intent: 'any' }))).got);
    page.cleanup();
  }
  return all;
}

/** A day that is printed beside a signature or above or below it. It stays when that one goes. */
export interface PrintedDay {
  page: number;
  text: string;
  rect: Rect;
}
type OnPage<T> = T & { page: number };
type Places = Map<string, OnPage<OwnersPlace>>;
export interface FormAround {
  /** What of it is for the owner alone, and whether it asks for a signature at all. */
  owners: Places;
  isToSign: boolean;
  /** Fields for a day that do not say which, the days that are printed, and whether one of them is that of a signature. */
  days: Places;
  printedDays: PrintedDay[];
  isDayOf: (page: number, day: readonly number[], signature: readonly number[]) => boolean;
  /** Fields for something else in which a text stands that nobody writes but to sign, as `/s/ Anna Muster`. */
  marked: Places;
  /** The words beside its fields, what the fields show, and what else is drawn there. */
  beside: Map<string, string>;
  pictures: Map<string, string[]>;
  looks: Map<string, Look>;
  /** Signatures that lie over its pages, those that are part of them, and what nobody can judge from here. */
  drawn: DrawnOver[];
  fixed: PartOfPage[];
  doubts: Doubt[];
}
/** As far as a day stands above or below its signature, and to its side, in points. */
const [OVER, ASIDE] = [60, 250];

/** What the pages of a form say of its fields and of who has signed. `isOfPage`: which pages, by their number from 1. */
export async function ownersPart(
  bytes: Buffer,
  isOfPage: (n: number) => boolean = () => true,
): Promise<FormAround> {
  const { got: pdf, end } = await opened(bytes);
  const made: FormAround = {
    ...{ owners: new Map(), isToSign: false, days: new Map(), marked: new Map() },
    ...{ printedDays: [], isDayOf: () => false },
    ...{ beside: new Map(), pictures: new Map(), looks: new Map(), drawn: [], fixed: [], doubts: [] },
  };
  const captions = new Map<number, Rect[]>();
  for (let n = 1; n <= pdf.numPages; n++) {
    if (!isOfPage(n)) continue;
    const { items, over, view } = await partsOf(pdf, n);
    const owners = ownersPlaces(items, over);
    const given = { page: n, view, items, over, owners };
    const { marks, judged } = hasToLook(given)
      ? await onDrawn(pdf, n, async (marks, pictureOf) => ({
          marks,
          judged: await judgePage(given, marks, pictureOf),
        }))
      : { marks: [], judged: NONE };
    const ground = new Ground(printed(items), marks);
    captions.set(
      n,
      ground.captions.map((c) => c.rect),
    );
    made.drawn.push(...drawnOver({ page: n, items, over, owners, looks: judged.looks, ground }));
    made.fixed.push(...judged.sure);
    made.doubts.push(...judged.doubts);
    for (const t of printed(items))
      for (const text of daysIn(t.text))
        made.printedDays.push({ page: n, text, rect: [t.left, t.y, t.right, t.y + t.height] });
    for (const a of over) {
      const look = judged.looks.get(a.id ?? '');
      if (a.subtype === 'Widget' && a.fieldName != null && look !== undefined) {
        const known = made.looks.get(a.fieldName);
        made.looks.set(a.fieldName, {
          isDrawn: look.isDrawn || known?.isDrawn === true,
          text: known?.text || look.text,
        });
      }
    }
    made.isToSign ||= over.some((a) => a.subtype === 'Widget') && asksForSignature(items);
    if (!over.some((a) => a.subtype === 'Widget')) continue;
    addPictures(made.pictures, over);
    for (const { fieldName: name, fieldValue: text, rect } of over) {
      const is = name == null || typeof text !== 'string' || owners.has(name) ? null : typedIs(text, '');
      if (is?.isMark !== true || name == null || typeof text !== 'string') continue;
      if (is.verdict === 'signed')
        made.marked.set(name, { part: 'signature', at: '', rect, isUnsure: false, page: n });
      // It may as well be a remark about somebody else's signature, so it stays, and the owner is told.
      else made.doubts.push({ page: n, at: name, text, rect: rect as unknown as Rect, why: 'field' });
    }
    for (const [name, place] of owners) made.owners.set(name, { ...place, page: n });
    for (const [name, place] of bareDays(items, over))
      if (!owners.has(name)) made.days.set(name, { ...place, part: 'date', page: n });
    for (const [name, words] of besideFields(items, over))
      // Two places that stand for the same choice, with other words at each: nobody can tell which are meant.
      if (!made.beside.has(name)) made.beside.set(name, words);
      else if (name.includes('\0') && made.beside.get(name) !== words) made.beside.set(name, '');
  }
  await end();
  made.isToSign ||= [...made.owners.values()].some(({ part }) => part === 'signature');
  made.isDayOf = (page, day, signature) => {
    if (isBeside(day, signature)) return true;
    const [[l = 0, b = 0, r = 0, t = 0], [left = 0, bottom = 0, right = 0, top = 0]] = [day, signature];
    const [low, high] = b >= top ? [top, b] : [t, bottom];
    if (high - low > OVER || l > right + ASIDE || r < left - ASIDE) return false;
    // The caption of the upper one of the two stands above it, and that of the lower one may stand between them.
    const between = (captions.get(page) ?? []).filter(
      ([from, under, , over]) =>
        over < high - 1 && under > low + 1 && from < Math.max(r, right) && from > Math.min(l, left) - ASIDE,
    );
    return between.length === 0 || (between.length === 1 && isOwn(between[0], b >= top ? signature : day));
  };
  return made;
}
/** Whether a caption stands right above the field that it is for. */
const isOwn = (caption: Rect | undefined, [left = 0, , , top = 0]: readonly number[]): boolean =>
  caption !== undefined && caption[1] - top < 10 && Math.abs(caption[0] - left) < 20;
const NONE: Judged = { sure: [], doubts: [], looks: new Map() };

/** What a page draws, for one piece of work. Its pictures are let go of afterwards, as each may take as much as a file. */
async function onDrawn<T>(
  pdf: Pdf,
  n: number,
  work: (
    marks: PageMark[],
    pictureOf: PictureOf,
    page: Page,
    drawn: { fnArray: readonly number[]; isDamaged: boolean },
  ) => Promise<T>,
): Promise<T> {
  const [page, { OPS: names }] = [await pageOf(pdf, n), await load()];
  const held = new Set<ArrayBuffer>();
  try {
    const { got: steps, isDamaged } = await heard(() => page.getOperatorList({ annotationMode: 1 }));
    return await work(marksOf(steps, names), picturesOn(page, held), page, {
      fnArray: steps.fnArray,
      isDamaged,
    });
  } finally {
    page.cleanup();
    await pdf.cleanup();
    // At once, and not when the memory is tidied some time later: the next page may be as large.
    for (const buffer of held) buffer.transfer(0);
  }
}
/** What a page draws, and by which steps of the library. `isDamaged`: a part of it could not be read. */
export interface DrawnPage {
  page: number;
  marks: PageMark[];
  steps: ReadonlySet<string>;
  isDamaged: boolean;
}
/** Goes through these pages, from 1, one after the other. Nothing of a page is kept for the next one. */
export async function eachDrawn(
  bytes: Buffer,
  pages: readonly number[],
  hear: (drawn: DrawnPage) => void,
): Promise<void> {
  if (pages.length === 0) return;
  const { OPS: names } = await load();
  const known = new Map(Object.entries(names).map(([name, n]) => [n, name]));
  const { got: pdf, end } = await opened(bytes);
  for (const n of pages) {
    const page = await pageOf(pdf, n);
    const { got, isDamaged } = await heard(() => page.getOperatorList({ annotationMode: 1 }));
    const steps = new Set(got.fnArray.map((fn) => known.get(fn) ?? ''));
    hear({ page: n, marks: marksOf(got, names), steps, isDamaged });
    page.cleanup();
    await pdf.cleanup();
  }
  await end();
}
/** `held`: the dots that only this page has. */
function picturesOn(page: Page, held: Set<ArrayBuffer>): PictureOf {
  // One that several pages show has such a name.
  const named = (name: string): Promise<Picture | null> =>
    new Promise((tell) => {
      (name.startsWith('g_') ? page.commonObjs : page.objs).get(name, tell);
    });
  const isPicture = (o: unknown): o is Picture =>
    typeof o === 'object' && o !== null && 'data' in o && ArrayBuffer.isView(o.data);
  return async (given) => {
    const {
      data,
      width = 0,
      height = 0,
    } = (typeof given === 'object' && given !== null ? given : {}) as {
      [K in keyof Picture]?: Picture[K] | string;
    };
    const name = typeof given === 'string' ? given : data;
    const found = typeof name === 'string' ? await named(name) : given;
    const { data: dots } = (found ?? {}) as { data?: unknown };
    if (typeof name === 'string' && !name.startsWith('g_') && ArrayBuffer.isView(dots))
      if (dots.buffer instanceof ArrayBuffer) held.add(dots.buffer);
    // A mask has one bit for each dot and does not say so.
    const picture = ArrayBuffer.isView(found) ? { kind: 1, width, height, data: found } : found;
    return isPicture(picture) ? { ...picture, kind: picture.kind ?? 1 } : null;
  };
}

/** All that stands on a page: its texts with their places, what lies over it, and what it draws. */
export interface SeenPage {
  /** From 1. */
  page: number;
  view: Rect;
  items: (Item | { type: string })[];
  over: Annotation[];
  marks: PageMark[];
  steps: ReadonlySet<string>;
  isDamaged: boolean;
  dots: Dots;
}
/** Reads and draws these pages, one after the other. Gives how many the file has. */
export async function seenPages(
  bytes: Buffer,
  pages: (count: number) => readonly number[],
  hear: (seen: SeenPage) => void,
): Promise<number> {
  const { got: pdf, isDamaged: isListDamaged, end } = await opened(bytes, true);
  const { OPS: names } = await load();
  const known = new Map(Object.entries(names).map(([name, n]) => [n, name]));
  for (const n of pages(pdf.numPages)) {
    const { items, over, view } = await partsOf(pdf, n);
    await onDrawn(pdf, n, async (marks, pictureOf, page, { fnArray, isDamaged }) => {
      const steps = new Set(fnArray.map((fn) => known.get(fn) ?? ''));
      const dots = await dotsOf(marks, view, penOf(page, pictureOf));
      hear({ ...{ page: n, view, items, over, marks, steps, dots }, isDamaged: isDamaged || isListDamaged });
    });
  }
  const count = pdf.numPages;
  await end();
  return count;
}
const penOf = (page: Page, pictureOf: PictureOf): Pen => ({
  pictureOf,
  outlineOf: (font, letter) => {
    const name = `${font}_path_${letter}`;
    return page.commonObjs.has(name) ? (page.commonObjs.get(name).path ?? null) : null;
  },
});

/** What the owner is shown of a page around a place, in points. */
const [SIDE, ABOVE, MOST_SHOWN] = [60, 24, 4];
/** All of them together have to fit into one answer. */
const MOST_BYTES = 1_800_000;
/** Pictures of these places as they are on the pages, each as a PNG. */
export async function cutOuts(
  bytes: Buffer,
  places: readonly { page: number; rect: Rect }[],
): Promise<Buffer[]> {
  if (places.length === 0) return [];
  const { got: pdf, end } = await opened(bytes, true);
  const out: Buffer[] = [];
  let size = 0;
  for (const { page: n, rect } of places.slice(0, MOST_SHOWN)) {
    const png = await onDrawn(pdf, n, (marks, pictureOf, page) => {
      const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
      const part: Rect = [
        ...([Math.max(left, rect[0] - SIDE), Math.max(bottom, rect[1] - ABOVE)] as const),
        ...([Math.min(right, rect[2] + SIDE), Math.min(top, rect[3] + ABOVE)] as const),
      ];
      return drawPart(marks, part, penOf(page, pictureOf));
    });
    size += png.length;
    if (size > MOST_BYTES) break;
    out.push(png);
  }
  await end();
  return out;
}
async function partsOf(
  pdf: Pdf,
  n: number,
): Promise<{ items: (Item | { type: string })[]; over: Annotation[]; view: Rect }> {
  const page = await pageOf(pdf, n);
  const { got: texts } = await heard(() => page.getTextContent({ disableNormalization: false }));
  const { got: over } = await overOf(pdf, page);
  const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
  page.cleanup();
  return { items: texts.items, over, view: [left, bottom, right, top] };
}

export async function openPdf(bytes: Buffer): Promise<Doc> {
  const { got: pdf, isDamaged: isListDamaged } = await opened(bytes);
  const read = new Map<number, Unit>();
  const [garbled, damaged] = [new Set<number>(), new Set<number>()];
  const fields = new Map<number, PageFields>();
  const recognised = await recognisedIn(bytes);
  const unit = async (i: number): Promise<Unit> => {
    const known = read.get(i);
    if (known !== undefined) return known;
    const at = `page ${i + 1}`;
    let text = '';
    try {
      const { got: page } = await heard(() => pdf.getPage(i + 1));
      const [left = 0, bottom = 0, right = 0, top = 0] = page.view;
      if (Math.abs((right - left) * (top - bottom)) * page.userUnit ** 2 > LIMITS.pagePixels)
        throw new DocFault('too_large', `${at} is larger than ${LIMITS.pagePixels / 1_000_000} megapixels`);
      const { got: texts, isDamaged } = await heard(() =>
        page.getTextContent({ disableNormalization: false }),
      );
      if (isDamaged) damaged.add(i + 1);
      const over = await overOf(pdf, page);
      const made = withFields(texts.items, over.got);
      const { filled, empty, unread, names } = made.fields;
      if (filled + empty + unread > 0) fields.set(i, made.fields);
      text = linesOf(made.items);
      if (filled === 0 && empty > 0 && linesOf(texts.items) === '')
        text = `[a form with ${plural(empty, 'empty field')}${
          names.length === 0
            ? ''
            : `: ${listed(
                names.map((n) => short(n, 60)),
                20,
              )}`
        }]`;
      page.cleanup();
    } catch (e) {
      if (e instanceof DocFault) throw e;
      damaged.add(i + 1);
    }
    const dense = text.replaceAll(/\s/g, '');
    const signs = dense.match(NO_LETTERS)?.length ?? 0;
    if (signs > 0 && signs * 10 >= dense.length) {
      garbled.add(i + 1);
      text = '';
    }
    const made = { at, text };
    read.set(i, made);
    return made;
  };
  const form = async (i: number): Promise<Unit> => {
    // Read like any other page first, which knows of damage and of pages that are too large.
    const { at } = await unit(i);
    try {
      const { items, over } = await partsOf(pdf, i + 1);
      return { at, text: fieldsOf(items, over, ownersFields(items, over)) };
    } catch {
      damaged.add(i + 1);
      return { at, text: '' };
    }
  };
  const pages = (all: ReadonlySet<number>): string => listed([...all].sort((a, b) => a - b).map(String));
  const inAll = (of: 'filled' | 'empty' | 'unread'): number =>
    [...fields.values()].reduce((n, f) => n + f[of], 0);
  return {
    ...{ kind: 'pdf', count: pdf.numPages, numbered: 'page', unit, form, comments: [] },
    outline: () => bookmarks(pdf),
    emptyFor: (i) => (damaged.has(i + 1) ? 'damaged' : garbled.has(i + 1) ? 'garbled' : undefined),
    // Of the pages that were read so far.
    get doubts() {
      const unread = inAll('unread');
      const off = new Set(recognised.flatMap((i) => (read.has(i) ? [i + 1] : [])));
      return [
        ...(pdf.isPureXfa ? ['The file is 1 form of the old kind (XFA). Its fields are not read.'] : []),
        ...(isListDamaged
          ? [
              `The list of pages is damaged. Only ${plural(pdf.numPages, 'page')} can be reached; others may be missing.`,
            ]
          : []),
        ...(damaged.size > 0
          ? [
              `${plural(damaged.size, 'page is', 'pages are')} damaged, so the text is missing or not whole: ${pages(damaged)}.`,
            ]
          : []),
        ...(garbled.size > 0
          ? [
              `The font of ${plural(garbled.size, 'page')} does not say which letters it shows, so the text cannot be read: ${pages(garbled)}.`,
            ]
          : []),
        ...(off.size > 0
          ? [
              `A program has read the words of ${plural(off.size, 'page')} off a picture, so single letters and numbers can be wrong: ${pages(off)}.`,
            ]
          : []),
        ...(unread > 0 ? [`${plural(unread, 'field')} of the form, as a signature, could not be read.`] : []),
      ];
    },
    get notes() {
      const [filled, empty] = [inAll('filled'), inAll('empty')];
      return filled + empty === 0
        ? []
        : [
            `The pages read have fields of a form: ${filled} with a value, as [filled in: …], [typed in: …] or [box "name": yes], and ${empty} empty, as [empty]. Part form names each of them, with the words beside it.`,
          ];
    },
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
