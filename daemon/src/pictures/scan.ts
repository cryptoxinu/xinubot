import type { ModelRef } from '../models/types.ts';
import type { PictureDesk } from './desk.ts';
import { isBare } from './note.ts';
import type { PictureRows } from './rows.ts';
import { PER_REQUEST, type PicturePlace, SCAN_BATCH, SCAN_PAGES } from './types.ts';

/** Pages that nobody could read, with the reason (rule 22). */
export interface UnreadPages {
  /** As they are named to a model: `1 to 4, 7`. */
  pages: string;
  why: string;
}
export interface Scan {
  /** Of the file. */
  total: number;
  /** Pages whose words code has read. */
  read: number[];
  /** Pages without words that a model looked at. */
  looked: number[];
  unread: UnreadPages[];
}
/** What a model is asked about pages that gave no words. */
export const PAGE_QUESTION =
  'These are pages of a scanned document, of which no words could be read by code. Write down what stands on each page, word for word where you can. For a page with nothing on it write only "empty".';

const LATE = 'this Mac was busy or could not read them in time. Ask for them again: what is read stays';

/**
 * Reads the pages of a scan by code, in their order, and keeps each one, so that a restart goes on where it stopped. Only
 * those without words go to a model, a few at a time.
 */
export async function readScan(
  p: { desk: PictureDesk; rows: PictureRows },
  o: {
    blob: string;
    /** Those that have no text of their own; null: all of them. */
    bare: { pages: readonly number[]; total: number } | null;
    at: PicturePlace;
    signal: AbortSignal;
    /** The time that is left, in milliseconds. */
    left: () => number;
    progress: (line: string) => void;
    /** Has a model look at pages. Gives what it said of each that it saw, and why it did not see the others. */
    look: (
      pages: number[],
    ) => Promise<{ said: Map<number, string>; by: ModelRef; why: string } | { why: string }>;
    /** Keeps what was said of a page. */
    keep: (page: number, text: string, by: ModelRef) => void;
  },
): Promise<Scan> {
  const { blob, signal } = o;
  const read: number[] = [];
  const empty: number[] = [];
  const looked: number[] = [];
  const why = new Map<string, number[]>();
  const unread = (page: number, reason: string): void => {
    const pages = why.get(reason);
    if (pages === undefined) why.set(reason, [page]);
    else pages.push(page);
  };
  /** The pages of the file, known after the first one. A file can say that it has any number of them. */
  let total = o.bare?.total ?? 1;
  const bare = o.bare?.pages;
  const wanted = (): number => bare?.length ?? total;

  for (let i = 0; i < Math.min(wanted(), SCAN_PAGES); i++) {
    const page = bare?.[i] ?? i + 1;
    if (signal.aborted || o.left() <= 0) {
      unread(page, LATE);
      continue;
    }
    if (i > 0 && i % SCAN_BATCH === 0) o.progress(`Read ${i} of ${Math.min(wanted(), SCAN_PAGES)} pages`);
    try {
      const note = await p.desk.within(o.left(), blob, page, 'words', false);
      if (note?.careful !== true) {
        unread(page, LATE);
        continue;
      }
      if (o.bare === null && note.pages !== undefined) total = note.pages;
      if (note.fault !== undefined) unread(page, 'they are damaged');
      else if (isBare(note) && note.hides.length === 0) empty.push(page);
      else read.push(page);
    } catch {
      unread(page, LATE);
    }
  }

  const known = new Map(p.rows.pageRefs(blob, o.at).map((r) => [r.page, r.description]));
  for (const page of empty) if (typeof known.get(page) === 'string') looked.push(page);
  const open = empty.filter((page) => !looked.includes(page));
  for (let i = 0; i < open.length; i += PER_REQUEST) {
    const pages = open.slice(i, i + PER_REQUEST);
    if (signal.aborted || o.left() <= 0) {
      for (const page of pages) unread(page, LATE);
      continue;
    }
    const got = await o.look(pages);
    for (const page of pages) {
      const said = 'said' in got ? got.said.get(page) : undefined;
      if (said === undefined || !('said' in got)) {
        unread(page, got.why);
        continue;
      }
      o.keep(page, said, got.by);
      looked.push(page);
    }
  }
  const unreadPages = [...why].map(([reason, pages]) => ({ pages: pagesOf(pages), why: reason }));
  if (wanted() > SCAN_PAGES)
    unreadPages.push({
      // Of a file with a great many pages these are not gone through one by one.
      pages: bare === undefined ? runOf([SCAN_PAGES + 1, total]) : pagesOf(bare.slice(SCAN_PAGES)),
      why: `only ${SCAN_PAGES} pages of one file are read. Ask for a page by its number`,
    });
  return { total, read, looked: looked.sort((a, b) => a - b), unread: unreadPages };
}

const runOf = ([a, b]: readonly [number, number]): string =>
  a === b ? String(a) : b === a + 1 ? `${a}, ${b}` : `${a} to ${b}`;
/** `1 to 4, 7` */
export function pagesOf(pages: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const p of [...pages].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last?.[1] === p - 1) last[1] = p;
    else runs.push([p, p]);
  }
  return runs.map(runOf).join(', ');
}
