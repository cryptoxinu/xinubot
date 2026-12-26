import { mkdirSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ErrorCode, Json, Labels, Origin } from '@xinu/proto';
import { pause } from '../clock.ts';
import type { DocFile } from '../documents/files.ts';
import type { DocumentWork } from '../documents/module.ts';
import { DocFault } from '../documents/limits.ts';
import { type Source, type Sources, Unread, type Worked } from '../documents/parser-process.ts';
import { SOURCES } from '../documents/request.ts';
import type { Change, Work } from '../documents/work.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { putNotice } from '../engine/health.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { joined } from '../tools/files/parts.ts';
import { CANCEL_MS, type DocsWorker } from './docs.ts';
import { dropFolder, makeFolder, placeOf, readIn, sha256Of } from './folder.ts';
import { compare } from './kinds/compare.ts';
import { ocr } from './kinds/ocr.ts';
import { pages } from './kinds/pages.ts';
import { toImages } from './kinds/to-images.ts';
import { type RouteRow, SAME_BYTES } from './routes.ts';
import { type Given, JobRows } from './rows.ts';
import type {
  Check,
  Input,
  JobFault,
  JobKind,
  JobOptions,
  JobRow,
  JobWork,
  Made,
  Output,
  Says,
} from './types.ts';

const POINTS = ['job_made', 'job_checked', 'job_giving', 'job_kept', 'job_given'] as const;
FAULT: defineFaultPoints('L50a', POINTS);

const MB = 1024 * 1024;
/** Of all inputs of one job together (rule 2). */
const MOST_BYTES = 200 * MB;
/** The most that may wait behind a job. Each is a call of a bot, and nobody waits for so many. */
const MOST_WAITING = 20;
/** While the daemon ends, nobody waits longer for the worker. The next daemon asks for its end again. */
const ENDING_MS = 2_000;

const KINDS: { [K in JobKind]: (job: JobWork<K>) => Promise<Made> } = {
  ...{ 'pdf.pages': pages, 'pdf.ocr': ocr },
  ...{ 'pdf.to_images': toImages, 'pdf.compare': compare },
};

export interface Asked {
  threadId: string;
  runId: string;
  bot: string;
  space: string;
  options: JobOptions;
  row: RouteRow;
  files: DocFile[];
  /** Asked right before the job is there: throws once the call that wants it is over. */
  going: () => void;
}
type Halt = 'stopped' | 'late' | 'ending';
interface Running {
  id: string;
  asked: Asked;
  inputs: Input[];
  labels: Labels;
  halt: AbortController;
  why: Halt | null;
  hasBegun: boolean;
  /** Xinu Host may have a worker for it. */
  isOut: boolean;
  line: string;
  hears: Set<(line: string) => void>;
  /** It is over, and its folder is gone if it had begun. */
  over: PromiseWithResolvers<void>;
}

export interface JobParts {
  /** The data folder. */
  data: string;
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  log: () => Logger;
  newId: () => string;
  docs: DocsWorker;
  documents: () => DocumentWork;
  /** For tests: another way to do a kind. */
  kinds?: Partial<typeof KINDS>;
}

/** The jobs on files, one at a time, each in a folder of its own (L50, rules 1 to 14). With none there is no timer. */
export class FileJobs {
  readonly rows: JobRows;
  readonly #p: JobParts;
  readonly #open = new Map<string, Running>();
  #last: Promise<void> = Promise.resolve();
  #isClosed = false;

  constructor(p: JobParts) {
    this.#p = p;
    this.rows = new JobRows(p.store);
  }

  /** Copies the files, writes the row and puts the job in line. Gives its id. */
  async start(asked: Asked): Promise<string> {
    if (this.#isClosed) throw new XinuError('tool_failed', 'the daemon is ending');
    if (this.#open.size >= MOST_WAITING)
      throw new XinuError('host_busy', 'too many jobs on files are waiting. Try again when some are done');
    const { data, clock, newId } = this.#p;
    const id = newId();
    const folder = await makeFolder(data, id);
    try {
      const { inputs, labels } = await this.#copied(folder, asked.files);
      asked.going();
      const { threadId, runId, bot, space, options } = asked;
      const args = { options, inputs: inputs.map(({ name, tag }) => ({ name, tag })) };
      const job: Running = {
        ...{ id, asked, inputs, labels, halt: new AbortController(), why: null, hasBegun: false },
        ...{ isOut: false, line: 'Waiting for another job on files', hears: new Set() },
        over: Promise.withResolvers<void>(),
      };
      this.rows.add({ id, threadId, runId, bot, space, labels, args }, clock.now());
      this.#open.set(id, job);
      this.#last = this.#last.then(() => this.#turn(job));
      return id;
    } catch (e) {
      await dropFolder(data, id);
      throw faultFrom(e);
    }
  }

  async #copied(folder: string, files: readonly DocFile[]): Promise<{ inputs: Input[]; labels: Labels }> {
    const inputs: Input[] = [];
    const all: Labels[] = [];
    let size = 0;
    for (const [i, file] of files.entries()) {
      const own = `input-${i + 1}`;
      const copy = await file.copy(join(folder, own));
      size += copy.size;
      if (size > MOST_BYTES)
        throw new XinuError(
          'too_large',
          'the files of one job hold more than 200 MB together. Give fewer of them',
        );
      const { labels } = await file.knownOf(copy.tag);
      if (!(await isPdf(join(folder, own)))) {
        const no = `${file.name} is no PDF, and jobs on files take PDFs alone`;
        const e = new XinuError('unsupported', no);
        // Whoever sent the file has named it.
        throw labels.untrusted || labels.private ? new Quoted(e, labels) : e;
      }
      inputs.push({ name: file.name, file: own, tag: copy.tag });
      all.push(labels);
    }
    return { inputs, labels: joined(all) };
  }

  /** Waits until the job is over, but no longer than `ms`. `progress` hears each new line. */
  async hold(
    id: string,
    ms: number,
    { signal, progress }: { signal: AbortSignal; progress: (line: string) => void },
  ): Promise<JobRow | null> {
    const job = this.#open.get(id);
    if (job !== undefined) {
      const done = new AbortController();
      job.hears.add(progress);
      progress(job.line);
      try {
        const waited = pause(this.#p.clock, ms, AbortSignal.any([signal, done.signal]));
        await Promise.race([job.over.promise, waited]);
      } finally {
        done.abort();
        job.hears.delete(progress);
      }
    }
    return this.rows.read(id);
  }

  /** The owner or the bot does not want it any more. From here on nothing begins and nothing is given out (rule 11). */
  stop(id: string): Promise<void> {
    const job = this.#open.get(id);
    if (job === undefined) return Promise.resolve();
    this.#halt(job, 'stopped');
    return job.over.promise;
  }
  stopRun(runId: string): void {
    for (const job of [...this.#open.values()]) if (job.asked.runId === runId) this.#halt(job, 'stopped');
  }
  stopAll(): void {
    for (const job of [...this.#open.values()]) this.#halt(job, 'stopped');
  }

  #halt(job: Running, why: Halt): void {
    if (job.why !== null) return;
    job.why = why;
    job.halt.abort();
    if (!job.hasBegun)
      this.#over(job, why === 'stopped' ? { state: 'cancelled' } : { state: 'failed', fault: ENDED });
    else if (why === 'stopped') this.rows.move(job.id, 'stopping');
  }

  #over(
    job: Running,
    end: {
      state: 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown';
      checks?: Check[];
      fault?: JobFault;
      given?: Given;
    },
    may?: () => boolean,
  ): boolean {
    const { state, ...rest } = end;
    const isEnded = this.rows.end(job.id, state, { at: this.#p.clock.now(), ...rest }, may, (t) => {
      if (state === 'unknown') unknown(t, job.asked.threadId);
    });
    if (!isEnded) return false;
    const failed = (end.checks ?? []).flatMap((c) => (c.ok === true ? [] : [c.name]));
    const { kind } = job.asked.options;
    const facts = { jobId: job.id, kind, route: 'library', state, failed: failed.join(', ') };
    this.#p.log().info('filejob.ended', facts);
    this.#open.delete(job.id);
    if (!job.hasBegun) job.over.resolve();
    return true;
  }

  async #turn(job: Running): Promise<void> {
    // It was stopped while it waited, and its row says so.
    if (job.why !== null) return dropFolder(this.#p.data, job.id);
    job.hasBegun = true;
    const { signal } = job.halt;
    const { maxSeconds, checks } = job.asked.row;
    const late = this.#p.clock.setTimer(maxSeconds * 1000, () => this.#halt(job, 'late'));
    try {
      this.rows.move(job.id, 'running');
      this.#says(job, 'Opening the file');
      const made = await until(this.#carryOut(job), signal);
      FAULT: await faultAt('job_made');
      const { bytes, all } = await this.#judged(job, made, checks);
      signal.throwIfAborted();
      if (all.some((c) => c.ok !== true)) this.#over(job, { state: 'declined', checks: all });
      else await this.#give(job, made, bytes, all);
    } catch (e) {
      await this.#failed(job, e);
    } finally {
      late.cancel();
      await dropFolder(this.#p.data, job.id).catch((e: unknown) => this.#p.log().error('filejob.folder', e));
      job.over.resolve();
    }
  }

  #says(job: Running, line: string): void {
    if (job.line === line) return;
    job.line = line;
    for (const hear of job.hears) hear(line);
  }

  /** The checks of the row, each with its answer, and the bytes that they have looked at (rules 5 to 8). */
  async #judged(
    job: Running,
    made: Made,
    names: readonly string[],
  ): Promise<{ bytes: Map<string, Buffer>; all: Check[] }> {
    const given = names.map(
      (name) => made.checks.find((c) => c.name === name) ?? { name, ok: null, detail: 'it did not answer' },
    );
    const others = made.checks.filter((c) => !names.includes(c.name));
    const bytes = new Map<string, Buffer>();
    FAULT: await faultAt('job_checked');
    for (const { file, sha256 } of [...made.files, ...(made.pictures ?? [])]) {
      const now = await readIn(placeOf(this.#p.data, job.id), file);
      if (sha256Of(now) === sha256) bytes.set(file, now);
    }
    const isAll = [...made.files, ...(made.pictures ?? [])].every(({ file }) => bytes.has(file));
    return { bytes, all: [...given, ...others, { name: SAME_BYTES, ok: isAll }] };
  }

  /** Those very bytes become files of the conversation, and the job is done, unless it was stopped a moment before (rule 8). */
  async #give(job: Running, made: Made, bytes: ReadonlyMap<string, Buffer>, checks: Check[]): Promise<void> {
    const { signal } = job.halt;
    const { labels } = job;
    const origin = originOf(labels);
    this.rows.gives(job.id);
    FAULT: await faultAt('job_giving');
    const keep = async (file: string, mediaType: Output['mediaType']): Promise<string> => {
      signal.throwIfAborted();
      const own = bytes.get(file) ?? Buffer.alloc(0);
      // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
      const stream = (async function* () {
        yield own;
      })();
      return (await this.#p.blobs().put(stream, { maxBytes: own.length, mediaType, origin, labels })).sha256;
    };
    const files: Output[] = [];
    for (const { file, ...told } of made.files) {
      const blob = await keep(file, told.mediaType);
      files.push({ blob, ...told });
    }
    for (const { file } of made.pictures ?? []) await keep(file, 'image/png');
    FAULT: await faultAt('job_kept');
    const { report, notes = [] } = made;
    const given = { files, notes, ...(report === undefined ? {} : { report }) };
    // In one transaction with the look at the stop, so that one of the two comes first for everybody.
    if (!this.#over(job, { state: 'done', checks, given }, () => !signal.aborted)) signal.throwIfAborted();
    FAULT: await faultAt('job_given');
  }

  async #failed(job: Running, e: unknown): Promise<void> {
    const isEnded =
      !job.isOut || (await this.#p.docs.cancel(job.id, job.why === 'ending' ? ENDING_MS : CANCEL_MS));
    if (job.why === 'stopped') this.#over(job, { state: isEnded ? 'cancelled' : 'unknown' });
    else if (job.why === 'late') {
      const { maxSeconds } = job.asked.row;
      const message = `it took longer than ${maxSeconds} seconds. Give a shorter file, or fewer pages`;
      this.#over(job, { state: 'failed', fault: { code: 'timeout', message } });
    } else if (job.why === 'ending') this.#over(job, { state: 'failed', fault: ENDED });
    else {
      const { code, message } = faultFrom(e);
      if (code === 'tool_failed')
        this.#p.log().error('filejob.failed', new Error(`${job.asked.options.kind}: ${code}`));
      this.#over(job, { state: 'failed', fault: { code, message } });
    }
  }

  #carryOut(job: Running): Promise<Made> {
    const { data, docs, documents } = this.#p;
    const { signal } = job.halt;
    const { options, row } = job.asked;
    const folder = placeOf(data, job.id);
    const inputs = job.inputs.map((input) => fileOf(folder, input));
    const sources: Sources = Object.fromEntries(inputs.map((s, i) => [SOURCES[i] ?? '', s]));
    const isAltered = job.inputs.some(({ tag }) => documents().isAltered(tag));
    const read = new Map<string, number>();
    let steps = 0;
    const parsed = (files: Sources, work: Work, stated?: Worked['stated']): Promise<Worked> => {
      signal.throwIfAborted();
      return documents().work(files, { work, signal, ...(stated === undefined ? {} : { stated }) });
    };
    const work: JobWork = {
      ...{ options, inputs: job.inputs, folder, signal, maxPages: row.maxPages },
      docs: async (says: Says, ask) => {
        const step = `${ask.op}-${++steps}`;
        const words = (done: number): string => (typeof says === 'string' ? says : says(done));
        this.#says(job, words(0));
        job.isOut = true;
        await docs.run(job.id, step, ask, { signal, done: (n) => this.#says(job, words(n)) });
        job.isOut = false;
        return join(folder, step);
      },
      put: async (name, bytes) => {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const file = await open(join(folder, name), 'wx', 0o600);
        await file.writeFile(bytes).finally(() => file.close());
        return sha256Of(bytes);
      },
      write: async (asked) => {
        this.#says(job, 'Making the new file');
        const change: Change = asked.op === 'take' && isAltered ? { ...asked, isAltered } : asked;
        const done = await parsed(sources, { is: 'write', change });
        const { made } = done;
        if (made === undefined) throw new XinuError('tool_failed', 'no file came of it');
        this.#says(job, 'Checking the new file');
        const next: Source = { name: 'made.pdf', copy: (to) => copyOf(made, to) };
        const [problem, answer] = await parsed(
          { ...sources, next },
          { is: 'check', change },
          done.stated,
        ).then(
          (checked) => [null, checked.answer] as const,
          (e: unknown) => {
            if (e instanceof Unread && !signal.aborted) return [e.fault.message, {}] as const;
            throw e;
          },
        );
        const told = done.answer['notes'];
        const notes = Array.isArray(told) ? told.filter((n): n is string => typeof n === 'string') : [];
        return { bytes: made, notes, problem, answer };
      },
      texts: async (input) => {
        this.#says(job, 'Reading the file');
        const done = await parsed({ input: fileOf(folder, input) }, { is: 'texts' });
        const { pages: all } = done.answer;
        if (!isTexts(all)) throw new XinuError('tool_failed', 'the file was read in another form');
        read.set(input.file, all.length);
        const count = [...read.values()].reduce((a, b) => a + b, 0);
        if (count > row.maxPages)
          throw new XinuError(
            'too_large',
            `the files have ${count} pages together, and one job takes at most ${row.maxPages}`,
          );
        return all;
      },
    };
    const kinds = { ...KINDS, ...this.#p.kinds };
    // Each kind gets the options of its own schema, which were held against it before the job was there.
    return (kinds[options.kind] as (job: JobWork) => Promise<Made>)(work);
  }

  /** What an earlier daemon has left: nothing of it goes on, and its worker ends before a new job begins (rule 12). */
  async recover(): Promise<void> {
    const left = this.rows.left();
    const folders = await readdir(placeOf(this.#p.data)).catch(() => []);
    const at = this.#p.clock.now();
    for (const { id, isGiving, threadId } of left)
      if (isGiving) this.rows.end(id, 'unknown', { at }, undefined, (t) => unknown(t, threadId));
      else this.rows.end(id, 'failed', { at, fault: ENDED });
    if (left.length + folders.length === 0) return;
    this.#last = this.#last.then(async () => {
      for (const { id } of left) await this.#p.docs.cancel(id);
      for (const id of folders) await dropFolder(this.#p.data, id);
    });
    this.#last = this.#last.catch((e: unknown) => this.#p.log().error('filejob.recover', e));
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    for (const job of [...this.#open.values()]) this.#halt(job, 'ending');
    await this.#last;
  }
}

const ENDED: JobFault = {
  code: 'tool_failed',
  message: 'Xinu Bot was ended while this ran. Nothing was given out; ask for it again',
};
/** Told once: the end of a job is written once, and this together with it (rule 11). */
const unknown = (t: Tx, threadId: string): void =>
  void putNotice(t, {
    ...{ code: 'file_job_unknown', threadId },
    text: 'A job on your files was stopped, and it cannot be said whether it had ended. Your own files are as they were.',
  });

/** What came of a bot is of the bot, unless a file of others is in it. */
export const originOf = (labels: Labels): Origin => (labels.untrusted ? 'untrusted' : 'agent');
const isTexts = (v: Json | undefined): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

async function isPdf(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(1024), 0, 1024, 0);
    return buffer.subarray(0, bytesRead).includes('%PDF-');
  } finally {
    await file.close();
  }
}
const fileOf = (folder: string, { name, file }: Input): Source => ({
  name: /\.pdf$/i.test(name) ? name : `${name}.pdf`,
  copy: async (to) => copyOf(await readWholeOf(join(folder, file)), to),
});
async function readWholeOf(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  return file.readFile().finally(() => file.close());
}
async function copyOf(bytes: Buffer, to: string): Promise<{ tag: string; size: number }> {
  const file = await open(to, 'wx', 0o600);
  await file.writeFile(bytes).finally(() => file.close());
  return { tag: sha256Of(bytes), size: bytes.length };
}

/** Ends with the signal, also where the work does not hear of it at once. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new XinuError('tool_failed', 'it was stopped'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** What went wrong, for the bot: in words of ours, or in those that a reader of files has for its file. */
function faultFrom(e: unknown): XinuError {
  if (e instanceof XinuError) return e;
  const fault = e instanceof Unread ? e.fault : e;
  if (fault instanceof DocFault) {
    const known = new XinuError(fault.code satisfies ErrorCode, fault.message);
    // Of a file whose bytes nobody has seen there is nothing to name.
    return e instanceof Unread && e.tag === '' ? known : new Quoted(known);
  }
  return new XinuError('tool_failed', 'the work on the file failed. Nothing was given out');
}
