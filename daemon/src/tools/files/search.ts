import { type Dirent, constants } from 'node:fs';
import { readdir } from 'node:fs/promises';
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
  kind: 'file' | 'folder' | 'link' | 'other';
}

const MOST_ENTRIES = 20_000;
/** A larger file is skipped, and the result counts it. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const REGEX_MS = 5_000;
const MAX_TEXT = 300;
/** What programs keep for themselves; a listing shows the folder and a search does not go into it. */
const QUIET = new Set(['.git', 'node_modules', '.venv', '__pycache__']);

const kindOf = (e: Dirent): Entry['kind'] =>
  e.isFile() ? 'file' : e.isDirectory() ? 'folder' : e.isSymbolicLink() ? 'link' : 'other';

/**
 * What is in a real folder, folder by folder and by name. A link is named and never followed. `mayEnter` leaves out what
 * the caller may not see.
 */
export async function* walk(
  root: string,
  o: { depth: number; mayEnter: (real: string) => boolean; signal: AbortSignal; quiet?: ReadonlySet<string> },
): AsyncGenerator<Entry> {
  const waiting: { real: string; depth: number }[] = [{ real: root, depth: 1 }];
  for (let seen = 0, next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const { real, depth } = next;
    // One that macOS keeps from us, or that is gone meanwhile, is left out. The root itself says why.
    const entries = await readdir(real, { withFileTypes: true }).catch((e: unknown) => {
      if (real === root) throw e;
      return [];
    });
    for (const e of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      o.signal.throwIfAborted();
      if (++seen > MOST_ENTRIES) return;
      const path = join(real, e.name);
      if (!o.mayEnter(path)) continue;
      yield { real: path, path: relative(root, path), kind: kindOf(e) };
      if (e.isDirectory() && depth < o.depth && o.quiet?.has(e.name) !== true)
        waiting.push({ real: path, depth: depth + 1 });
    }
  }
}

export async function search(
  root: string,
  q: { query: string; in: 'content' | 'name'; regex: boolean; glob?: string; limit: number },
  o: { clock: Clock; mayEnter: (real: string) => boolean; signal: AbortSignal },
): Promise<{ matches: Found[]; files: string[]; skipped: number; truncated: boolean }> {
  const matcher = q.regex ? new RegexWorker(q.query, o.clock) : null;
  const plain = q.query.toLowerCase();
  const linesOf = async (text: string, most: number): Promise<[number, string][]> => {
    if (matcher !== null) return matcher.lines(text, most);
    const found: [number, string][] = [];
    if (!text.toLowerCase().includes(plain)) return found;
    for (const [n, line] of text.split('\n').entries())
      if (found.length < most && line.toLowerCase().includes(plain)) found.push([n + 1, line]);
    return found;
  };
  const matches: Found[] = [];
  const files = new Set<string>();
  let skipped = 0;
  try {
    for await (const e of walk(root, { ...o, depth: Infinity, quiet: QUIET })) {
      const name = e.path.split('/').at(-1) ?? '';
      if (q.glob !== undefined && !matchesGlob(q.glob.includes('/') ? e.path : name, q.glob)) continue;
      const left = q.limit + 1 - matches.length;
      if (left <= 0) break;
      if (q.in === 'name') {
        if ((await linesOf(name, 1)).length > 0) matches.push({ path: e.path });
        continue;
      }
      if (e.kind !== 'file') continue;
      const text = await textOf(e.real);
      if (text === null) {
        skipped++;
        continue;
      }
      for (const [line, found] of await linesOf(text, left)) {
        matches.push({ path: e.path, line, text: found.trim().slice(0, MAX_TEXT) });
        files.add(e.real);
      }
    }
  } finally {
    await matcher?.end();
  }
  return {
    matches: matches.slice(0, q.limit),
    files: [...files],
    skipped,
    truncated: matches.length > q.limit,
  };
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
  for (let n = 0; n < lines.length && found.length < most; n++)
    if (pattern.test(lines[n].slice(0, 10000))) found.push([n + 1, lines[n]]);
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

  async lines(text: string, most: number): Promise<[number, string][]> {
    const began = this.#clock.now();
    const { promise, resolve, reject } = Promise.withResolvers<[number, string][]>();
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
