import { type Dirent, constants } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { join, matchesGlob, relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { openReal } from '../paths/open.ts';

export interface Found {
  /** From the folder that was searched. */
  path: string;
  line?: number;
  text?: string;
}
export interface Entry {
  real: string;
  path: string;
  version?: string;
  modifiedAt?: number;
  size?: number;
  kind: 'file' | 'folder' | 'link' | 'other';
}

/** The number of a line, the line, and where in it the thing was found. */
type Hit = [line: number, text: string, at: number];
export interface Searched {
  matches: Found[];
  files: string[];
  /** Files that were not looked into: too large, no text, or closed to the caller. */
  skipped: number;
  /** Folders that were not looked into: those of programs, and those that are closed. */
  skippedFolders: number;
  /** There is more than one search looks at. */
  isCut: boolean;
  /** There are more matches, or there may be. */
  truncated: boolean;
}

export const MOST_ENTRIES = 20_000;
/** A larger file is skipped, and the result counts it. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const REGEX_MS = 5_000;
const MAX_TEXT = 300;
/** Of a long line: so much of it stands before what was found. */
const BEFORE = 100;
/** What programs keep for themselves; a listing shows the folder and a search does not go into it. */
const QUIET = new Set(['.git', 'node_modules', '.venv', '__pycache__']);

const kindOf = (e: Dirent): Entry['kind'] =>
  e.isFile() ? 'file' : e.isDirectory() ? 'folder' : e.isSymbolicLink() ? 'link' : 'other';

/** So many names come from the disk at once. */
const AT_ONCE = 256;

/** At most so many things of one folder. Of a wider one nobody reads the rest, however many they are. */
async function thingsIn(
  real: string,
  o: { most: number; signal: AbortSignal; isLate?: () => boolean },
): Promise<{ things: Dirent[]; isCut: boolean }> {
  const things: Dirent[] = [];
  for await (const e of await opendir(real, { bufferSize: AT_ONCE })) {
    o.signal.throwIfAborted();
    if (things.length >= o.most || o.isLate?.() === true) return { things, isCut: true };
    things.push(e);
  }
  return { things, isCut: false };
}

/**
 * What is in a real folder, folder by folder and by name. A link is named and never followed. `mayEnter` leaves out what
 * the caller may not see. `leftOut` hears of each thing that is not looked at, and of `rest` when there are too many, or
 * when it is late.
 */
export async function* walk(
  root: string,
  o: {
    depth: number;
    mayEnter: (real: string) => boolean;
    signal: AbortSignal;
    quiet?: ReadonlySet<string>;
    leftOut?: (what: Entry['kind'] | 'rest') => void;
    most?: number;
    isLate?: () => boolean;
  },
): AsyncGenerator<Entry> {
  const waiting: { real: string; depth: number }[] = [{ real: root, depth: 1 }];
  let left = o.most ?? MOST_ENTRIES;
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const { real, depth } = next;
    // One that macOS keeps from us, or that is gone meanwhile, is left out. The root itself says why.
    const { things, isCut } = await thingsIn(real, { ...o, most: left }).catch((e: unknown) => {
      if (real === root || o.signal.aborted) throw e;
      o.leftOut?.('folder');
      return { things: [], isCut: false };
    });
    left -= things.length;
    for (const e of things.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      o.signal.throwIfAborted();
      const path = join(real, e.name);
      if (!o.mayEnter(path)) {
        o.leftOut?.(kindOf(e));
        continue;
      }
      yield { real: path, path: relative(root, path), kind: kindOf(e) };
      if (!e.isDirectory() || depth >= o.depth) continue;
      if (o.quiet?.has(e.name) === true) o.leftOut?.('folder');
      else waiting.push({ real: path, depth: depth + 1 });
    }
    if (isCut) return o.leftOut?.('rest');
  }
}

export async function search(
  root: string,
  q: { query: string; in: 'content' | 'name'; regex: boolean; glob?: string; limit: number },
  o: {
    entries?: (cut: () => void) => AsyncGenerator<Entry>;
    read?: (real: string) => Promise<Buffer>;
    clock: Clock;
    mayEnter: (real: string) => boolean;
    signal: AbortSignal;
    most?: number;
  },
): Promise<Searched> {
  const matcher = q.regex ? new RegexWorker(q.query, o.clock) : null;
  const plain = q.query.toLowerCase();
  const linesOf = async (text: string, most: number): Promise<Hit[]> => {
    if (matcher !== null) return matcher.lines(text, most);
    const found: Hit[] = [];
    if (!text.toLowerCase().includes(plain)) return found;
    for (const [n, line] of text.split('\n').entries()) {
      const at = line.toLowerCase().indexOf(plain);
      if (found.length < most && at >= 0) found.push([n + 1, line, at]);
    }
    return found;
  };
  const matches: Found[] = [];
  const files = new Set<string>();
  let [skipped, skippedFolders, isCut] = [0, 0, false];
  const leftOut = (what: Entry['kind'] | 'rest'): void => {
    if (what === 'rest') isCut = true;
    else if (what === 'folder') skippedFolders++;
    else skipped++;
  };
  try {
    let reads = 0;
    const entries =
      o.entries?.(() => leftOut('rest')) ?? walk(root, { ...o, depth: Infinity, quiet: QUIET, leftOut });
    for await (const e of entries) {
      o.signal.throwIfAborted();
      const name = e.path.split('/').at(-1) ?? '';
      if (q.glob !== undefined && !matchesGlob(q.glob.includes('/') ? e.path : name, q.glob)) continue;
      const left = q.limit + 1 - matches.length;
      if (left <= 0) break;
      if (q.in === 'name') {
        if ((await linesOf(name, 1)).length > 0) matches.push({ path: e.path });
        continue;
      }
      if (e.kind !== 'file') continue;
      if (o.read && ++reads > 200) {
        isCut = true;
        break;
      }
      if (o.read && (e.size ?? 0) > MAX_FILE_BYTES) {
        skipped++;
        continue;
      }
      const data = await o.read?.(e.real);
      const text =
        data === undefined
          ? await textOf(e.real)
          : data.subarray(0, 8000).includes(0)
            ? null
            : data.toString('utf8');
      if (text === null) {
        skipped++;
        continue;
      }
      for (const [line, found, at] of await linesOf(text, left)) {
        matches.push({ path: e.path, line, text: around(found, at) });
        files.add(e.real);
      }
    }
  } finally {
    await matcher?.end();
  }
  return {
    matches: matches.slice(0, q.limit),
    files: [...files],
    ...{ skipped, skippedFolders, isCut },
    truncated: isCut || matches.length > q.limit,
  };
}

/** What the model reads of a line: its beginning, or of a long one the part with what was found. */
function around(line: string, at: number): string {
  const plain = line.trim();
  const from = at - (line.length - line.trimStart().length) - BEFORE;
  if (plain.length <= MAX_TEXT || from <= 0) return plain.slice(0, MAX_TEXT);
  return `…${plain.slice(from, from + MAX_TEXT)}`;
}

/** Null for what is no text, is too large or cannot be opened. */
async function textOf(real: string): Promise<string | null> {
  try {
    const file = await openReal(real, constants.O_RDONLY);
    try {
      const { size } = await file.stat();
      if (size > MAX_FILE_BYTES) return null;
      const data = await file.readFile();
      return data.subarray(0, 8000).includes(0) ? null : data.toString('utf8');
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/** It holds no import, so that it runs in a bundle too. */
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const pattern = new RegExp(workerData, 'i');
parentPort.on('message', ({ text, most }) => {
  const found = [];
  const lines = text.split('\\n');
  for (let n = 0; n < lines.length && found.length < most; n++) {
    const at = lines[n].search(pattern);
    if (at >= 0) found.push([n + 1, lines[n], at]);
  }
  parentPort.postMessage(found);
});
`;

/** A pattern can take for ever, so it runs where it can be ended. The whole search has 5 seconds of it. */
class RegexWorker {
  readonly #worker: Worker;
  readonly #clock: Clock;
  #left = REGEX_MS;

  constructor(pattern: string, clock: Clock) {
    try {
      new RegExp(pattern, 'i');
    } catch {
      throw new XinuError(
        'invalid_argument',
        'this is no regular expression; for plain text leave regex out',
      );
    }
    this.#clock = clock;
    this.#worker = new Worker(WORKER, { eval: true, workerData: pattern, env: {} });
  }

  async lines(text: string, most: number): Promise<Hit[]> {
    const began = this.#clock.now();
    const { promise, resolve, reject } = Promise.withResolvers<Hit[]>();
    const late = this.#clock.setTimer(this.#left, () =>
      reject(
        new XinuError('invalid_argument', 'the pattern takes too long; use a simpler one or plain text'),
      ),
    );
    const failed = (e: unknown): void => reject(e);
    this.#worker.once('message', resolve).once('error', failed);
    this.#worker.postMessage({ text, most });
    try {
      return await promise;
    } finally {
      late.cancel();
      this.#left = Math.max(1, this.#left - (this.#clock.now() - began));
      this.#worker.off('message', resolve).off('error', failed);
    }
  }

  async end(): Promise<void> {
    await this.#worker.terminate();
  }
}
