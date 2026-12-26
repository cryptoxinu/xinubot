import { short, tokensOf } from './answer.ts';
import { ANSWER_TOKENS, DocFault, wrong } from './limits.ts';
import { folded } from './query/conditions.ts';
import { OF_TEXTS, Telling, plural } from './telling.ts';
import type { DocResult } from './types.ts';

/** One piece of a document with the place by which a reader finds it: a paragraph, a slide, a page. */
export interface Unit {
  at: string;
  text: string;
  /** 1 to 9 for a heading. */
  level?: number;
}
export interface Remark {
  /** The piece that it stands beside. */
  at: string;
  by: string;
  text: string;
}
/** A document as its readers hand it over. A page of a PDF is read when it is asked for. */
export interface Doc {
  kind: 'docx' | 'pptx' | 'pdf' | 'html' | 'text';
  /** Pieces in the order of the file. */
  count: number;
  unit(i: number): Promise<Unit>;
  /** The fields of a form on that piece, by name, with the words beside them. Empty for one without fields. */
  form?: (i: number) => Promise<Unit>;
  /** `page` or `slide` where the file has such, with their number. */
  numbered: 'page' | 'slide' | null;
  outline(): Promise<Unit[]>;
  comments: readonly Remark[];
  /** What could not be read, and what is known beside the text. They may grow while pieces are read. */
  readonly doubts: readonly string[];
  readonly notes: readonly string[];
  /** Why a piece without text has none, where that is known. */
  emptyFor?(i: number): 'damaged' | 'garbled' | undefined;
}
export const DOC_PARTS = ['outline', 'text', 'comments', 'page', 'slide', 'form'] as const;
export type DocPart = (typeof DOC_PARTS)[number];

/** The pages of a PDF that are pictures, and how many it has. */
export async function barePages(doc: Doc): Promise<{ pages: number[]; total: number }> {
  if (doc.kind !== 'pdf') throw new DocFault('unsupported', `a ${doc.kind} file has no scanned pages`);
  const pages: number[] = [];
  for (let i = 0; i < doc.count; i++)
    if (isBlank((await doc.unit(i)).text) && doc.emptyFor?.(i) === undefined) pages.push(i + 1);
  return { pages, total: doc.count };
}

/** The same document with recognised words where a page has none of its own. */
export function withScans(doc: Doc, scans: Record<number, string> | undefined): Doc {
  if (scans === undefined || Object.keys(scans).length === 0 || doc.kind !== 'pdf') return doc;
  let used = 0;
  return {
    ...doc,
    async unit(i) {
      const u = await doc.unit(i);
      const words = isBlank(u.text) ? scans[i + 1] : undefined;
      if (words === undefined) return u;
      used++;
      return { ...u, text: words };
    },
    get doubts() {
      const of =
        used === 0
          ? []
          : [
              'Pages that are pictures were read by recognising their letters, so single letters and figures may be wrong.',
            ];
      return [...doc.doubts, ...of];
    },
    get notes() {
      return doc.notes;
    },
  };
}

/** A place in the text: the piece, and the sign in it. A model gives it back as one number. */
const STEP = 10_000_000;
/** Processor time after which a search through a long file rests and says where to go on. */
const REST_MS = 10_000;
const cpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const isBlank = (text: string): boolean => text.trim() === '';

/** What stands before the text of a piece, on each answer that has some of it. */
const headOf = (u: Unit): string => `[${u.at}] ${u.level === undefined ? '' : `${'#'.repeat(u.level)} `}`;
/** How many signs of a text fit, cut at the end of a word where there is one. */
function cutAt(text: string, tokens: number): number {
  let [low, high] = [0, text.length];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tokensOf(text.slice(0, middle)) <= tokens) low = middle;
    else high = middle - 1;
  }
  const space = text.slice(0, low).search(/\s\S*$/);
  const at = low < text.length && space > low / 2 ? space + 1 : low;
  // A sign outside the first plane is two units, which stay together.
  return at > 0 && at < text.length && /[\ud800-\udbff]/.test(text[at - 1] ?? '') ? at - 1 : at;
}

/** The pieces of one answer, and the room that is left in it. */
interface Page {
  lines: string[];
  places: string[];
  left: number;
}
/** Adds a piece from this sign on. Null when all of it had room, else the sign at which the next answer goes on. */
function put(page: Page, o: { at: string; head: string; text: string }, inside: number): number | null {
  const { at, head, text } = o;
  const rest = text.slice(inside);
  const cost = tokensOf(head + rest);
  if (cost <= page.left) {
    page.left -= cost;
    page.lines.push(head + rest);
    page.places.push(at);
    return null;
  }
  // A piece begins on the next answer unless it alone is longer than one.
  if (page.lines.length > 0 && cost <= ANSWER_TOKENS / 2) return inside;
  const cut = cutAt(rest, page.left - tokensOf(head) - 20);
  if (cut > 0) {
    page.lines.push(head + rest.slice(0, cut));
    page.places.push(at);
  }
  return inside + cut;
}

const range = (places: readonly string[]): string[] =>
  places.length < 2 ? [...places] : [`${places[0]} to ${places.at(-1)}`];

export interface ReadArgs {
  part?: DocPart;
  n?: number;
  query?: string;
  offset?: number;
}

/** Answers with one part of a document, never with more than a model may get at once. */
export async function readDoc(doc: Doc, tag: string, o: ReadArgs): Promise<DocResult> {
  const part = o.part ?? (o.query === undefined ? 'outline' : 'text');
  const base: DocResult = { kind: doc.kind, tag, exact: true, locators: [], total: doc.count };
  if (part === 'comments') return remarks(doc, base, o);
  if (part === 'outline') return outline(doc, base, o);
  if (part === 'text') return pieces(doc, base, { ...o, from: 0, to: doc.count });
  if (part === 'form') return fieldsOf(doc, base, o);
  if (doc.numbered !== part) {
    const has =
      doc.numbered === null
        ? `${doc.kind === 'docx' ? 'A Word file has no fixed pages' : 'It has no pages'}; read outline or text`
        : `This file has ${doc.numbered}s`;
    throw wrong(`there is no ${part} in a ${doc.kind} file. ${has}`);
  }
  if (o.n === undefined) throw wrong(`which ${part}? Give n, 1 to ${doc.count}`);
  if (o.n > doc.count) throw new DocFault('not_found', `the file has ${doc.count} ${part}s`);
  return pieces(doc, base, { ...o, from: o.n - 1, to: o.n });
}

async function fieldsOf(doc: Doc, base: DocResult, o: ReadArgs): Promise<DocResult> {
  const { form } = doc;
  if (form === undefined) throw wrong('only a PDF has fields to fill');
  if (o.n !== undefined && o.n > doc.count)
    throw new DocFault('not_found', `the file has ${doc.count} pages`);
  const [from, to] = o.n === undefined ? [0, doc.count] : [o.n - 1, o.n];
  const found = await pieces(doc, base, { ...o, from, to, unit: form });
  if (found.text !== '' || found.nextOffset !== undefined) return found;
  // A search that finds nothing, and the end of a long form, say nothing of whether there are fields.
  if (o.query !== undefined || o.offset !== undefined) return found;
  return { ...found, notes: [...(found.notes ?? []), 'There are no fields to fill here.'] };
}

async function pieces(
  doc: Doc,
  base: DocResult,
  o: ReadArgs & { from: number; to: number; unit?: (i: number) => Promise<Unit> },
): Promise<DocResult> {
  const sought = o.query === undefined ? null : folded(o.query);
  if (sought === '') throw wrong('query may not be empty');
  const offset = o.offset ?? o.from * STEP;
  let [i, inside] = [Math.floor(offset / STEP), offset % STEP];
  if (i < o.from || i >= Math.max(o.to, 1)) throw wrong('offset is the number that nextOffset gave');
  const scanned: number[] = [];
  let bare = 0;
  const began = cpuMs();
  // Room for the places, the empty pages and the notes.
  const page: Page = { lines: [], places: [], left: ANSWER_TOKENS - NOTE_TOKENS };
  let next: number | undefined;
  for (; i < o.to; i++, inside = 0) {
    if (cpuMs() - began > REST_MS && i > Math.floor(offset / STEP)) {
      next = i * STEP;
      break;
    }
    const u = await (o.unit === undefined ? doc.unit(i) : o.unit(i));
    if (isBlank(u.text)) {
      if (o.unit === undefined && doc.kind === 'pdf' && doc.emptyFor?.(i) === undefined) {
        if (scanned.length < 200) scanned.push(i + 1);
        bare++;
      }
      continue;
    }
    if (sought !== null && !folded(u.text).includes(sought)) continue;
    const to = put(page, { at: u.at, head: headOf(u), text: u.text }, inside);
    if (to === null) continue;
    next = i * STEP + to;
    break;
  }
  const { lines, places } = page;
  const looked = next === undefined ? o.to : Math.floor(next / STEP);
  const telling = tellingOf(doc);
  telling.settle('cells', [
    ...(bare > 0
      ? [
          `${plural(bare, 'page')} ${bare === 1 ? 'holds' : 'hold'} no text, only pictures or nothing; see scanned.`,
        ]
      : []),
    ...(sought !== null && next !== undefined
      ? [`Looked through ${looked} of ${doc.count} so far. Go on with offset.`]
      : []),
  ]);
  return {
    ...base,
    text: lines.join('\n'),
    locators: sought === null ? range(places) : places.slice(0, 100),
    ...(next === undefined ? {} : { nextOffset: next }),
    ...(scanned.length === 0 ? {} : { scanned }),
    ...said(telling),
  };
}
/** Room for the places, the empty pages and the notes. */
const NOTE_TOKENS = 1_000;
function tellingOf(doc: Doc): Telling {
  const telling = new Telling(OF_TEXTS);
  telling.settle('file', doc.doubts);
  telling.note(...doc.notes);
  return telling;
}
function said(telling: Telling): { exact: boolean; notes?: string[] } {
  let left = NOTE_TOKENS - 500;
  const notes = telling.lines(12, (n) => (left -= tokensOf(n)) >= 0).map((n) => short(n, 300));
  return { exact: telling.isExact, ...(notes.length === 0 ? {} : { notes }) };
}

async function outline(doc: Doc, base: DocResult, o: ReadArgs): Promise<DocResult> {
  const all = await doc.outline();
  const from = o.offset ?? 0;
  if (from > all.length) throw wrong('offset is the number that nextOffset gave');
  let left = ANSWER_TOKENS - NOTE_TOKENS - 200;
  const items = [];
  for (const u of all.slice(from)) {
    const item = { level: u.level ?? 1, text: short(u.text, 200), at: u.at };
    if ((left -= tokensOf(item) + 1) < 0) break;
    items.push(item);
  }
  // The pages at the front say whether a PDF has text at all.
  const scanned: number[] = [];
  const looked = doc.kind === 'pdf' && from === 0 ? Math.min(doc.count, FIRST_PAGES) : 0;
  for (let i = 0; i < looked; i++)
    if (isBlank((await doc.unit(i)).text) && doc.emptyFor?.(i) === undefined) scanned.push(i + 1);
  const next = from + items.length;
  const telling = tellingOf(doc);
  if (all.length === 0) telling.note('The file has no headings. Read part text.');
  telling.settle(
    'cells',
    scanned.length === 0
      ? []
      : [
          scanned.length === looked
            ? `None of the first ${looked} pages holds text. They are pictures, so nothing of them could be read here.`
            : `${scanned.length} of the first ${looked} pages hold no text; see scanned.`,
        ],
  );
  return {
    ...{ ...base, outline: items, locators: range(items.map((x) => x.at)) },
    ...(next < all.length ? { nextOffset: next } : {}),
    ...(scanned.length === 0 ? {} : { scanned }),
    ...said(telling),
  };
}
const FIRST_PAGES = 30;

function remarks(doc: Doc, base: DocResult, o: ReadArgs): DocResult {
  const sought = o.query === undefined ? null : folded(o.query);
  const found = doc.comments.filter((c) => sought === null || folded(`${c.by} ${c.text}`).includes(sought));
  // The same kind of place as in the text: the comment, and the sign in it.
  const offset = o.offset ?? 0;
  const from = Math.floor(offset / STEP);
  if (from > 0 && from >= found.length) throw wrong('offset is the number that nextOffset gave');
  const page: Page = { lines: [], places: [], left: ANSWER_TOKENS - 500 };
  let next: number | undefined;
  for (const [i, c] of found.slice(from).entries()) {
    const piece = { at: c.at, head: `[${c.at}] ${short(c.by, 80)}: `, text: c.text };
    const to = put(page, piece, i === 0 ? offset % STEP : 0);
    if (to === null) continue;
    next = (from + i) * STEP + to;
    break;
  }
  const isPdf = doc.kind === 'pdf';
  const telling = new Telling(['cells']);
  telling.settle('cells', isPdf ? ['Comments of a PDF are not read, so 0 of them are told here.'] : []);
  if (!isPdf && found.length === 0) telling.note('There are no comments.');
  return {
    ...{ ...base, total: found.length, text: page.lines.join('\n') },
    locators: [...new Set(page.places)],
    ...(next === undefined ? {} : { nextOffset: next }),
    ...said(telling),
  };
}
