import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DocFault, LIMITS, broken } from '../limits.ts';
import { short } from '../answer.ts';
import { listed, plural } from '../telling.ts';
import type { Doc, Unit } from '../text.ts';
import { type Annotation, type Item, type PageFields, withFields } from './fields.ts';
import { besideFields, fieldsOf } from './captions.ts';
import {
  type DrawnOver,
  type PartOfPage,
  type Picture,
  type StepNames,
  type Steps,
  drawnOver,
  partOfPage,
} from './by-hand.ts';
import { type OwnersPlace, asksForSignature, ownersFields, ownersPlaces } from './owners-fields.ts';

/** The part of `pdfjs-dist` that is used here. It is loaded only for a PDF, as it is large. */
interface Page {
  view: number[];
  userUnit: number;
  getTextContent(o: { disableNormalization: boolean }): Promise<{ items: (Item | { type: string })[] }>;
  getAnnotations(o: { intent: 'any' }): Promise<Annotation[]>;
  getOperatorList(o: { annotationMode: number }): Promise<Steps>;
  objs: Pictures;
  commonObjs: Pictures;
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
}
interface Library {
  getDocument(o: object): { promise: Promise<Pdf> };
  OPS: StepNames;
}

/** Drawing is never asked for, and without these two names the library looks for a native module and complains. */
class Nothing {}

/**
 * How the letters of some scripts are numbered (`cmaps`), and the readers of pictures as scanners and fax machines write
 * them (`wasm`). The folders lie beside the bundle, and in the package else.
 */
function folderOf(name: 'cmaps' | 'wasm'): string {
  const beside = join(import.meta.dirname, name);
  if (existsSync(beside)) return `${beside}/`;
  return `${join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), name)}/`;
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

async function opened(bytes: Buffer): Promise<{ got: Pdf; isDamaged: boolean }> {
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
    return await heard(() => loading.promise);
  } catch (e) {
    if (named(e) === 'PasswordException')
      throw new DocFault(
        'unsupported',
        'the file is protected with a password. Ask for a copy saved without one',
      );
    throw broken('it is no sound PDF');
  }
}

/** What stands in each field of a form, by its name. A box is `yes` or `no`. */
export async function valuesIn(bytes: Buffer): Promise<Map<string, string>> {
  const { got: pdf } = await opened(bytes);
  const values = new Map<string, string>();
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    for (const a of (await heard(() => page.getAnnotations({ intent: 'any' }))).got) {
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
    const page = await pdf.getPage(n);
    addPictures(all, (await heard(() => page.getAnnotations({ intent: 'any' }))).got);
    page.cleanup();
  }
  return all;
}

export interface FormAround {
  /** What of it is for the owner alone, and whether it asks for a signature at all. */
  owners: Map<string, OwnersPlace & { page: number }>;
  isToSign: boolean;
  /** The words beside its fields, and what the fields show. */
  beside: Map<string, string>;
  pictures: Map<string, string[]>;
  /** Signatures that lie over its pages, and those that are part of them. */
  drawn: DrawnOver[];
  fixed: PartOfPage[];
}
export async function ownersPart(bytes: Buffer): Promise<FormAround> {
  const { got: pdf } = await opened(bytes);
  const pictures = new Map<string, string[]>();
  const owners: FormAround['owners'] = new Map();
  const beside = new Map<string, string>();
  const [drawn, fixed]: [DrawnOver[], PartOfPage[]] = [[], []];
  let isToSign = false;
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items, over } = await partsOf(pdf, n);
    const places = ownersPlaces(items, over);
    drawn.push(...drawnOver(n, items, over, places));
    fixed.push(...(await partOfPage({ page: n, items, over, owners: places }, () => stepsOf(pdf, n))));
    if (!over.some((a) => a.subtype === 'Widget')) continue;
    addPictures(pictures, over);
    for (const [name, place] of places) owners.set(name, { ...place, page: n });
    for (const [name, words] of besideFields(items, over)) if (!beside.has(name)) beside.set(name, words);
    isToSign ||= asksForSignature(items);
  }
  const isSignatureThere = [...owners.values()].some(({ part }) => part === 'signature');
  return { owners, isToSign: isToSign || isSignatureThere, beside, pictures, drawn, fixed };
}
/** How a page is drawn, without what lies over it. */
async function stepsOf(
  pdf: Pdf,
  n: number,
): Promise<{ steps: Steps; names: StepNames; pictureOf: (given: unknown) => Promise<Picture | null> }> {
  const [page, { OPS: names }] = [await pdf.getPage(n), await load()];
  const { got: steps } = await heard(() => page.getOperatorList({ annotationMode: 0 }));
  // One that several pages show has such a name.
  const named = (name: string): Promise<Picture | null> =>
    new Promise((tell) => (name.startsWith('g_') ? page.commonObjs : page.objs).get(name, tell));
  const isPicture = (o: unknown): o is Picture =>
    typeof o === 'object' && o !== null && 'data' in o && ArrayBuffer.isView(o.data);
  return {
    ...{ steps, names },
    async pictureOf(given) {
      const {
        data,
        width = 0,
        height = 0,
      } = (typeof given === 'object' ? given : {}) as {
        [K in keyof Picture]?: Picture[K] | string;
      };
      const name = typeof given === 'string' ? given : data;
      const found = typeof name === 'string' ? await named(name) : given;
      // A mask has one bit for each dot and does not say so.
      const picture = ArrayBuffer.isView(found) ? { kind: 1, width, height, data: found } : found;
      return isPicture(picture) ? { ...picture, kind: picture.kind ?? 1 } : null;
    },
  };
}
async function partsOf(
  pdf: Pdf,
  n: number,
): Promise<{ items: (Item | { type: string })[]; over: Annotation[] }> {
  const page = await pdf.getPage(n);
  const { got: texts } = await heard(() => page.getTextContent({ disableNormalization: false }));
  const { got: over } = await heard(() => page.getAnnotations({ intent: 'any' }));
  page.cleanup();
  return { items: texts.items, over };
}

export async function openPdf(bytes: Buffer): Promise<Doc> {
  const { got: pdf, isDamaged: isListDamaged } = await opened(bytes);
  const read = new Map<number, Unit>();
  const [garbled, damaged] = [new Set<number>(), new Set<number>()];
  const fields = new Map<number, PageFields>();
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
      const over = await heard(() => page.getAnnotations({ intent: 'any' }));
      const made = withFields(texts.items, over.got);
      const { filled, empty, unread, names } = made.fields;
      if (filled + empty + unread > 0) fields.set(i, made.fields);
      text = linesOf(made.items);
      if (text === '' && empty > 0)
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
    const { items, over } = await partsOf(pdf, i + 1);
    return { at, text: fieldsOf(items, over, ownersFields(items, over)) };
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
        ...(unread > 0 ? [`${plural(unread, 'field')} of the form, as a signature, could not be read.`] : []),
      ];
    },
    get notes() {
      const [filled, empty] = [inAll('filled'), inAll('empty')];
      return filled + empty === 0
        ? []
        : [
            `The pages read have fields of a form: ${filled} with a value, as [filled in: …], [typed in: …] or [box: yes], and ${empty} empty. Part form names each of them, with the words beside it.`,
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
