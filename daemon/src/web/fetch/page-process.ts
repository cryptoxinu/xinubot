import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Socket } from 'node:net';
import type { Clock } from '../../ports.ts';
import { KeeperLink, type KeeperParts } from '../../tools/shell/keeper-link.ts';
import { profile } from '../../tools/shell/profile.ts';
import { type Runtime, ownRuntime, packagesOf } from '../../tools/shell/runtime.ts';
import {
  type ExtractAnswer,
  type ExtractJob,
  MOST_FEEDS,
  MOST_PARTS,
  type PageJob,
  type Read,
} from './extract-job.ts';
import { MOST_MEDIA, type PageMedia } from './media.ts';

/** Rule 21. */
const HEAP_MB = 256;
const MOST_MS = 10_000;
/** All of it, with what lies outside the heap. */
const MOST_BYTES = 640 * 1024 ** 2;
/** Of one answer. The longest text, with each sign written as six, is shorter. */
const MOST_ANSWER = 16 * 1024 ** 2;
const LINE_END = 10;
const LOOK_MS = 400;
const START_MS = 10_000;
const SANDBOX = '/usr/bin/sandbox-exec';

/** Beside the bundle it is a bundle of its own. */
const BUNDLED = join(import.meta.dirname, 'page-reader.mjs');
const isBundled = existsSync(BUNDLED);
const PROGRAM = isBundled ? BUNDLED : join(import.meta.dirname, 'page-reader.ts');
/** All that it may read beside the runtime: itself, and from the source also its packages. */
const OWN_FILES = isBundled ? import.meta.dirname : resolve(import.meta.dirname, '../../../..');

/**
 * Why we ended it. `keeper`: nobody could have ended it after us. `stray`: it spoke when nothing was asked, or of
 * something else.
 */
export type Ended = 'late' | 'full' | 'keeper' | 'stray';
const FAILED = { late: 'too_slow', full: 'too_large', keeper: 'no_reader', stray: 'broken' } as const;

export interface ReaderParts extends KeeperParts {
  /** For tests: the program in the place of the real one. */
  reader?: string;
}

let runtime: Runtime | null = null;

/** The sandbox of a job without a workspace: it reads its own program, and writes, starts and reaches nothing. */
export function readerRules(mark: string, files = OWN_FILES): string {
  runtime ??= ownRuntime();
  const nothing = { readFiles: [], readRoots: [], writeRoots: [], noStart: [], noRead: [] };
  const own = isBundled ? [files] : [files, packagesOf(files)];
  const each = (kind: string): string => own.map((path) => `(${kind} ${JSON.stringify(path)})`).join(' ');
  return [
    profile(nothing, { developer: null, runtime, mark }),
    '(deny process-fork)',
    // The last rule wins: our own app is among the folders that no job may read.
    `(allow file-read-metadata ${each('path-ancestors')})`,
    `(allow file-read* ${each('subpath')})`,
  ].join('\n');
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The fields that are there and of this type. */
const only = (
  read: Partial<Read>,
  names: readonly (keyof Read)[],
  type: 'string' | 'number',
): Partial<Read> => Object.fromEntries(names.filter((n) => typeof read[n] === type).map((n) => [n, read[n]]));
/**
 * What a page may have made of the program that read it is taken for nothing but an answer of this form. Null: it is no
 * answer to this job.
 */
function answerIn(line: string, id: string): ExtractAnswer | null {
  const a = JSON.parse(line) as { id?: unknown; read?: Partial<Read>; failed?: unknown };
  if (a.id !== id) return null;
  const { read } = a;
  if (read === undefined)
    return { failed: a.failed === 'too_large' || a.failed === 'no_selector' ? a.failed : 'broken' };
  return {
    read: {
      ...{ title: text(read.title), site: text(read.site), text: text(read.text) },
      ...{ scripts: Number(read.scripts) || 0, payers: read.payers === true },
      ...(read.signIn === true ? { signIn: true } : {}),
      ...only(read, ['icon', 'picture', 'publishedAt', 'author', 'edge'], 'string'),
      ...only(read, ['pagesLeft', 'hidden', 'beside'], 'number'),
      ...(Array.isArray(read.parts) ? { parts: read.parts.slice(0, MOST_PARTS).map(text) } : {}),
      ...(Array.isArray(read.feeds) ? { feeds: read.feeds.slice(0, MOST_FEEDS).map(text) } : {}),
      ...(Array.isArray(read.media) ? { media: read.media.slice(0, MOST_MEDIA).map(mediaIn) } : {}),
    },
  };
}

function mediaIn(m: Partial<PageMedia> | null): PageMedia {
  const language = text(m?.language).slice(0, 40);
  return {
    ...{ is: m?.is === 'words' ? 'words' : 'sound', url: text(m?.url) },
    ...(language === '' ? {} : { language }),
    ...(m?.byProgram === true ? { byProgram: true } : {}),
  };
}

/** One program that reads pages, from its start to its end. It reads one page at a time. */
export class PageProcess {
  readonly #child: ChildProcess;
  readonly #keeper: KeeperLink | null;
  readonly #clock: Clock;
  readonly #ended = Promise.withResolvers<void>();
  #heard: ((line: string | null) => void) | null = null;
  /** The answer as far as it has come. */
  #parts: Buffer[] = [];
  #size = 0;
  isGone = false;
  /** Null when it is there, was stopped, or died of itself. */
  why: Ended | null = null;

  private constructor(child: ChildProcess, keeper: KeeperLink | null, clock: Clock) {
    [this.#child, this.#keeper, this.#clock] = [child, keeper, clock];
    const gone = (): void => {
      this.isGone = true;
      this.#keeper?.close();
      this.#heard?.(null);
      this.#ended.resolve();
    };
    child.on('error', gone);
    child.on('exit', gone);
    child.stdin?.on('error', () => undefined);
    child.stdout?.on('data', (bytes: Buffer) => this.#hear(bytes));
  }

  /** Null when it does not work. On a Mac that is also so when nobody could end it after a crash of the daemon. */
  static async start(o: ReaderParts): Promise<PageProcess | null> {
    const node = [`--max-old-space-size=${HEAP_MB}`, '--max-semi-space-size=16', o.reader ?? PROGRAM];
    let [program, args] = [process.execPath, node];
    let keeper: KeeperLink | null = null;
    if (process.platform === 'darwin') {
      const mark = `xinu.job.${randomUUID()}`;
      const kept = await KeeperLink.start(mark, o);
      if (kept === null) return null;
      ({ keeper } = kept);
      [program, args] = [SANDBOX, ['-p', readerRules(mark), process.execPath, ...node]];
    }
    // Nothing of the daemon's surroundings, and nothing that it says is ours.
    const child = spawn(program, args, { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    const made = new PageProcess(child, keeper, o.clock);
    const first = await made.#line(START_MS);
    if (first !== null) return made;
    await made.stop();
    return null;
  }

  /** `bytes` are sent as they are. Whatever becomes of the program, this answers. */
  async read(job: PageJob, bytes: Uint8Array): Promise<ExtractAnswer> {
    this.#hold(true);
    const id = randomUUID();
    this.#child.stdin?.write(`${JSON.stringify({ ...job, id, size: bytes.length } satisfies ExtractJob)}\n`);
    this.#child.stdin?.write(bytes);
    const line = this.#line(MOST_MS);
    const looking = new AbortController();
    void this.#watch(looking.signal);
    try {
      const said = await line;
      const a = said === null ? null : answerIn(said, id);
      if (a !== null) return a;
      if (said !== null) this.#kill('stray');
      // One that dies of itself had no memory left.
      return { failed: this.why === null ? 'too_large' : FAILED[this.why] };
    } catch {
      this.#kill();
      return { failed: 'broken' };
    } finally {
      looking.abort();
      this.#hold(false);
    }
  }

  async stop(): Promise<void> {
    this.#kill();
    await this.#ended.promise;
  }

  /** It has no children, so with it all is gone. */
  #kill(why: Ended | null = null): void {
    if (!this.isGone) this.why = why;
    this.isGone = true;
    this.#child.kill('SIGKILL');
  }

  #hear(bytes: Buffer): void {
    if (this.isGone) return;
    if (this.#heard === null) return this.#kill('stray');
    const at = bytes.indexOf(LINE_END);
    const part = at < 0 ? bytes : bytes.subarray(0, at);
    this.#parts.push(part);
    this.#size += part.length;
    if (this.#size > MOST_ANSWER) return this.#kill('full');
    if (at < 0) return;
    const line = Buffer.concat(this.#parts).toString('utf8');
    const heard = this.#heard;
    [this.#parts, this.#size, this.#heard] = [[], 0, null];
    // Its answer stands, and it gets no other page.
    if (at + 1 < bytes.length) this.#kill('stray');
    heard(line);
  }

  /** The next line, or null when it ends before or takes longer, which ends it. */
  #line(most: number): Promise<string | null> {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    if (this.isGone) return Promise.resolve(null);
    this.#heard = resolve;
    const timer = this.#clock.setTimer(most, () => this.#kill('late'));
    return promise.finally(() => {
      timer.cancel();
      this.#heard = null;
    });
  }

  /** The heap has a limit of its own; this one is for what lies beside it. A page that is read at once is never looked at. */
  async #watch(signal: AbortSignal): Promise<void> {
    while (this.#keeper !== null) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = this.#clock.setTimer(LOOK_MS, resolve);
      signal.addEventListener('abort', () => (timer.cancel(), resolve()), { once: true });
      await promise;
      if (signal.aborted || this.isGone) return;
      const now = await this.#keeper.ask('look');
      // One that has ended has let its keeper go.
      if (signal.aborted || this.isGone) return;
      if (now === null) return this.#kill('keeper');
      if (now.members.reduce((sum, p) => sum + p.memory, 0) > MOST_BYTES) return this.#kill('full');
    }
  }

  /** One that rests does not keep the daemon from its end. */
  #hold(yes: boolean): void {
    for (const x of [this.#child, this.#child.stdin as Socket, this.#child.stdout as Socket])
      if (yes) x.ref();
      else x.unref();
  }
}
