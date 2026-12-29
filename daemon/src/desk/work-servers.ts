import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { XinuError } from '../errors.ts';
import { type Part, tarOf } from '../export/tar.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { PARCEL } from '../mcp/guest-start.ts';
import { NONE } from '../tools/labels.ts';
import type { JobResult, ServerChild } from '../tools/shell/runner.ts';
import type { WorkHands } from './work-hands.ts';
import { folderOf } from './work-rows.ts';
import type { MacWork, ServerJob } from './work.ts';

/** The guest is asked for its output so often right after a word, and ever less often after that. */
const [SOONEST_MS, LATEST_MS] = [25, 1000];
/** So many looks in a row may go wrong before nobody is there any more. */
const MOST_FAILED = 5;

export interface ThereAsk {
  runId?: string;
  /** The connection that it belongs to. */
  account: string;
  space: string;
  /** The pinned copy of its files, just held against its digest. */
  copy: string;
  hosts: readonly string[];
  argv: string[];
  first: Uint8Array;
  needsNode: boolean;
  isNew: boolean;
  /** Hears of each host once that it asked for and does not get. */
  refused: (host: string) => void;
}
/** Runs the servers that came with plug-ins. */
export interface ServersThere {
  serve(a: ThereAsk, signal: AbortSignal): Promise<ServerChild>;
}

/** The servers that came with plug-ins, in the account for work of the bot's own Mac and nowhere else (R-729). */
export class WorkServers implements ServersThere {
  readonly #p: { clock: Clock; log: () => Logger; work: MacWork; hands: WorkHands };

  constructor(p: { clock: Clock; log: () => Logger; work: MacWork; hands: WorkHands }) {
    this.#p = p;
  }

  async serve(a: ThereAsk, signal: AbortSignal): Promise<ServerChild> {
    const { clock, log, work, hands } = this.#p;
    const folder = folderOf(a.account);
    const { space, hosts, argv, first, isNew, refused } = a;
    let pipes: Pipes | null = null;
    let isLost = false;
    const job = await work.serve(
      {
        ...{ space, folder, hosts, argv, first, isNew, refused },
        ...(a.runId === undefined ? {} : { runId: a.runId }),
        async brings(attempt) {
          if (a.needsNode)
            await hands.program({ attempt, project: folder, name: 'node', from: process.execPath });
          await hands.put(attempt, folder, async (to) => ({
            ...{ name: PARCEL, labels: NONE },
            ...(await pack(a.copy, to, clock.now())),
          }));
        },
        onLost() {
          isLost = true;
          void pipes?.kill();
        },
      },
      signal,
    );
    pipes = new Pipes(job, clock, log);
    if (isLost || signal.aborted) await pipes.kill();
    else signal.addEventListener('abort', () => void pipes?.kill(), { once: true });
    return pipes;
  }
}

/** Writes all files of a folder into one archive. */
async function pack(from: string, to: string, at: number): Promise<{ bytes: number; sha256: string }> {
  const found = (await readdir(from, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
  const paths = found.map((e) => join(e.parentPath, e.name)).sort();
  async function* parts(): AsyncGenerator<Part> {
    for (const path of paths)
      yield { path: relative(from, path), size: (await stat(path)).size, data: createReadStream(path) };
  }
  const file = await open(to, 'wx', 0o600);
  const sum = createHash('sha256');
  let bytes = 0;
  try {
    for await (const piece of tarOf(parts(), at)) {
      sum.update(piece);
      bytes += piece.byteLength;
      await file.writeFile(piece);
    }
  } finally {
    await file.close();
  }
  return { bytes, sha256: sum.digest('hex') };
}

/** The pipes of a program over there. What it writes beside its answers is read by nobody, so `stderr` is empty. */
class Pipes implements ServerChild {
  readonly stdin: Writable;
  readonly stdout = new Readable({ read: () => undefined });
  readonly stderr = Readable.from([]);
  readonly exited: Promise<JobResult>;
  readonly #job: ServerJob;
  readonly #clock: Clock;
  readonly #log: () => Logger;
  readonly #over = Promise.withResolvers<JobResult>();
  readonly #began: number;
  #spokeAt: number;
  #wake: () => void = () => undefined;
  #end: Promise<void> | null = null;

  constructor(job: ServerJob, clock: Clock, log: () => Logger) {
    [this.#job, this.#clock, this.#log] = [job, clock, log];
    this.exited = this.#over.promise;
    this.#began = this.#spokeAt = clock.elapsed();
    this.stdin = new Writable({
      write: (data: Buffer, _, done) => {
        // A pipe that nobody reads is no error of whoever writes: the end of the program says it all.
        void job
          .say(data)
          .then(
            () => this.#spoke(),
            (e: unknown) => this.#fails(e),
          )
          .finally(() => done());
      },
    });
    void this.#listens();
  }

  /** Ends it with everything that it has begun. */
  kill(): Promise<void> {
    return this.#ends({ status: 'killed' });
  }
  #ends(how: Pick<JobResult, 'status' | 'exitCode'>): Promise<void> {
    this.#end ??= (async () => {
      this.#wake();
      this.stdin.destroy();
      // Keep the exit pending while the guest retries an unconfirmed stop.
      await this.#job.end();
      this.stdout.push(null);
      const used = { memoryBytes: 0, cpuMs: 0 };
      this.#over.resolve({ ...how, output: '', used, durationMs: this.#clock.elapsed() - this.#began });
    })();
    return this.#end;
  }
  #fails(e: unknown): void {
    if (this.#isOver()) return;
    this.#log().error('desk.server', e);
    void this.kill();
  }
  #spoke(): void {
    this.#spokeAt = this.#clock.elapsed();
    this.#wake();
  }

  async #listens(): Promise<void> {
    let from = 0;
    let failed = 0;
    while (!this.#isOver()) {
      try {
        const seen = await this.#job.look(from);
        // It was ended meanwhile, and its pipe with it.
        if (this.#isOver()) return;
        failed = 0;
        const data = Buffer.from(seen.data ?? '', 'base64');
        from += data.byteLength;
        if (data.byteLength > 0) {
          this.#spokeAt = this.#clock.elapsed();
          this.stdout.push(data);
        }
        if (from < seen.bytes && data.byteLength > 0) continue;
        if (seen.state !== 'running')
          return void this.#ends({
            status: 'exited',
            ...(seen.exitCode === undefined ? {} : { exitCode: seen.exitCode }),
          });
      } catch (e) {
        // One that is gone with its Mac does not come back; an answer that was lost on its way does.
        failed += 1;
        if (failed >= MOST_FAILED || (e instanceof XinuError && e.code === 'not_found'))
          return this.#fails(e);
      }
      await this.#pause();
    }
  }
  #isOver(): boolean {
    return this.#end !== null;
  }
  /** Until the next look, or until something is said. */
  async #pause(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#wake = resolve;
    const since = this.#clock.elapsed() - this.#spokeAt;
    const timer = this.#clock.setTimer(Math.min(LATEST_MS, SOONEST_MS + since / 10), resolve);
    await promise;
    timer.cancel();
  }
}
