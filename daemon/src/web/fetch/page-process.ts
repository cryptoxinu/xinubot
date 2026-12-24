import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Socket } from 'node:net';
import type { Clock } from '../../ports.ts';
import { KeeperLink, type KeeperParts } from '../../tools/shell/keeper-link.ts';
import { profile } from '../../tools/shell/profile.ts';
import { type Runtime, ownRuntime } from '../../tools/shell/runtime.ts';
import type { ExtractAnswer, ExtractJob, Read } from './extract-job.ts';

/** Rule 21. */
const HEAP_MB = 256;
const MOST_MS = 10_000;
/** All of it, with what lies outside the heap. */
const MOST_BYTES = 640 * 1024 ** 2;
const LOOK_MS = 400;
const START_MS = 10_000;
const SANDBOX = '/usr/bin/sandbox-exec';

/** Beside the bundle it is a bundle of its own. */
const BUNDLED = join(import.meta.dirname, 'page-reader.mjs');
const isBundled = existsSync(BUNDLED);
const PROGRAM = isBundled ? BUNDLED : join(import.meta.dirname, 'page-reader.ts');
/** All that it may read beside the runtime: itself, and from the source also its packages. */
const OWN_FILES = isBundled ? import.meta.dirname : resolve(import.meta.dirname, '../../../..');

let runtime: Runtime | null = null;

/** The sandbox of a job without a workspace: it reads its own program, and writes, starts and reaches nothing. */
export function readerRules(mark: string): string {
  runtime ??= ownRuntime();
  const nothing = { readFiles: [], readRoots: [], writeRoots: [], noStart: [], noRead: [] };
  const own = JSON.stringify(OWN_FILES);
  return [
    profile(nothing, { developer: null, runtime, mark }),
    '(deny process-fork)',
    // The last rule wins: our own app is among the folders that no job may read.
    `(allow file-read-metadata (path-ancestors ${own}))`,
    `(allow file-read* (subpath ${own}))`,
  ].join('\n');
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The fields that are there and of this type. */
const only = (
  read: Partial<Read>,
  names: readonly (keyof Read)[],
  type: 'string' | 'number',
): Partial<Read> => Object.fromEntries(names.filter((n) => typeof read[n] === type).map((n) => [n, read[n]]));
/** What a page may have made of the program that read it is taken for nothing but an answer of this form. */
function answerIn(line: string): ExtractAnswer {
  const a = JSON.parse(line) as { read?: Partial<Read>; failed?: unknown };
  const { read } = a;
  if (read === undefined) return { failed: a.failed === 'too_large' ? 'too_large' : 'broken' };
  return {
    read: {
      ...{ title: text(read.title), site: text(read.site), text: text(read.text) },
      ...{ scripts: Number(read.scripts) || 0, payers: read.payers === true },
      ...(read.signIn === true ? { signIn: true } : {}),
      ...only(read, ['icon', 'picture', 'publishedAt', 'author', 'edge'], 'string'),
      ...only(read, ['pagesLeft', 'hidden', 'beside'], 'number'),
    },
  };
}

/** One program that reads pages, from its start to its end. It reads one page at a time. */
export class PageProcess {
  readonly #child: ChildProcess;
  readonly #keeper: KeeperLink | null;
  readonly #clock: Clock;
  readonly #ended = Promise.withResolvers<void>();
  #heard: ((line: string | null) => void) | null = null;
  isGone = false;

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
    createInterface({ input: child.stdout as Socket }).on('line', (l) => this.#heard?.(l));
  }

  /** Null when it does not work. On a Mac that is also so when nobody could end it after a crash of the daemon. */
  static async start(o: KeeperParts): Promise<PageProcess | null> {
    const node = [`--max-old-space-size=${HEAP_MB}`, '--max-semi-space-size=16', PROGRAM];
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
  async read(job: Omit<ExtractJob, 'size'>, bytes: Uint8Array): Promise<ExtractAnswer> {
    this.#hold(true);
    this.#child.stdin?.write(`${JSON.stringify({ ...job, size: bytes.length } satisfies ExtractJob)}\n`);
    this.#child.stdin?.write(bytes);
    let isLate = false;
    const line = this.#line(MOST_MS, () => (isLate = true));
    const looking = new AbortController();
    void this.#watch(looking.signal);
    try {
      const said = await line;
      if (said === null) return { failed: isLate ? 'too_slow' : 'too_large' };
      return answerIn(said);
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
  #kill(): void {
    this.isGone = true;
    this.#child.kill('SIGKILL');
  }

  /** The next line, or null when it ends before or takes longer, which ends it. */
  #line(most: number, late: () => void = () => undefined): Promise<string | null> {
    const { promise, resolve } = Promise.withResolvers<string | null>();
    if (this.isGone) return Promise.resolve(null);
    this.#heard = resolve;
    const timer = this.#clock.setTimer(most, () => {
      late();
      this.#kill();
    });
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
      if (signal.aborted) return;
      // Without a keeper nobody could end it any more.
      if (now === null || now.members.reduce((sum, p) => sum + p.memory, 0) > MOST_BYTES) return this.#kill();
    }
  }

  /** One that rests does not keep the daemon from its end. */
  #hold(yes: boolean): void {
    for (const x of [this.#child, this.#child.stdin as Socket, this.#child.stdout as Socket])
      if (yes) x.ref();
      else x.unref();
  }
}
