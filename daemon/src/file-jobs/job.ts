import { constants, mkdirSync } from 'node:fs';
import { open, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ErrorCode, Json, Labels, Origin } from '@xinu/proto';
import { pause } from '../clock.ts';
import type { DocFile } from '../documents/files.ts';
import type { DocumentWork } from '../documents/module.ts';
import { DocFault } from '../documents/limits.ts';
import { type Source, type Sources, Unread, type Worked } from '../documents/parser-process.ts';
import { OF_DIGITAL } from '../documents/pdf/signed-pages.ts';
import { SOURCES } from '../documents/request.ts';
import type { Change, Work } from '../documents/work.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { putNotice } from '../engine/health.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { joined } from '../tools/files/parts.ts';
import { checkReturned } from './checks/returned.ts';
import { CANCEL_MS, type DocsWorker } from './docs.ts';
import { dropFolder, makeFolder, placeOf, plainName, readIn, sha256Of } from './folder.ts';
import { madeBy, markChecked } from './handoff.ts';
import { compare } from './kinds/compare.ts';
import { ocr } from './kinds/ocr.ts';
import { pages } from './kinds/pages.ts';
import { redact } from './kinds/redact.ts';
import { toImages } from './kinds/to-images.ts';
import { DRAFT_NOTE, toWord } from './kinds/to-word.ts';
import { toWorkbook } from './kinds/to-workbook.ts';
import { closeCard, isWhole, reviewOf } from './review.ts';
import { type RouteRow, SAME_BYTES } from './routes.ts';
import { type Given, JobRows } from './rows.ts';
import {
  type Check,
  DRAFTS,
  type Found,
  type Handoff,
  type Input,
  type JobFault,
  type JobKind,
  type JobOptions,
  type JobRow,
  type JobWork,
  type Made,
  type Output,
  type Place,
  type Says,
  WORD,
  WORKBOOK,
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

/** What stands in the folder of a job that waits for the owner, beside its files. */
const ASKED = 'asked.json';
/** The file that the owner gave back. */
const RETURNED = 'returned';

const KINDS: { [K in JobKind]: (job: JobWork<K>) => Promise<Made | Found> } = {
  ...{ 'pdf.pages': pages, 'pdf.ocr': ocr },
  ...{ 'pdf.to_images': toImages, 'pdf.compare': compare },
  ...{ 'pdf.redact': redact, 'pdf.to_word': toWord, 'pdf.to_workbook': toWorkbook },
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
/** The same for a file that the owner works on in a program of their own (rule 28). */
export type HandedOver = Omit<Asked, 'row'> & Pick<Handoff, 'app' | 'why'>;
type Halt = 'stopped' | 'late' | 'ending';
interface Running {
  id: string;
  asked: Pick<Asked, 'threadId' | 'runId' | 'options' | 'row'>;
  inputs: Input[];
  labels: Labels;
  halt: AbortController;
  why: Halt | null;
  hasBegun: boolean;
  /** The owner has said that these places are all, or has given back a file. */
  agreed?: Place[];
  handoff?: Handoff;
  /** It waits for the owner, and its folder with it. */
  isKept: boolean;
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
  start(asked: Asked): Promise<string> {
    return this.#begun(asked, ({ id, inputs, labels, row }) => {
      this.rows.add(row, this.#p.clock.now());
      this.#inLine(running(id, asked, { inputs, labels }));
      return Promise.resolve();
    });
  }

  /** Nothing works on it here: the job waits for a file of the owner from its first moment (rule 28). */
  handOver(asked: HandedOver): Promise<string> {
    return this.#begun(asked, async ({ folder, inputs, labels, row }) => {
      const [input] = inputs;
      if (input === undefined) throw new XinuError('invalid_argument', 'there is no file');
      const bytes = await readIn(folder, input.file);
      const blob = await this.#keep(bytes, 'application/pdf', labels);
      asked.going();
      const { app, why } = asked;
      const handoff = { ...(app === undefined ? {} : { app }), ...(why === undefined ? {} : { why }), blob };
      this.rows.add({ ...row, handoff }, this.#p.clock.now());
    });
  }

  async #begun(
    asked: Omit<Asked, 'row'>,
    then: (o: {
      id: string;
      folder: string;
      inputs: Input[];
      labels: Labels;
      row: Pick<JobRow, 'id' | 'threadId' | 'runId' | 'bot' | 'space' | 'labels' | 'args'>;
    }) => Promise<void>,
  ): Promise<string> {
    if (this.#isClosed) throw new XinuError('tool_failed', 'the daemon is ending');
    this.#requireRoom();
    const { data, newId } = this.#p;
    const id = newId();
    const folder = await makeFolder(data, id);
    try {
      const { inputs, labels } = await this.#copied(folder, asked.files);
      const { threadId, runId, bot, space, options } = asked;
      if (options.kind === 'pdf.redact')
        await putNew(join(folder, ASKED), Buffer.from(JSON.stringify(options)));
      asked.going();
      const args = { options: told(options), inputs: inputs.map(({ name, tag }) => ({ name, tag })) };
      await then({ id, folder, inputs, labels, row: { id, threadId, runId, bot, space, labels, args } });
      return id;
    } catch (e) {
      await dropFolder(data, id);
      throw faultFrom(e);
    }
  }
  #requireRoom(): void {
    if (this.#open.size >= MOST_WAITING)
      throw new XinuError('host_busy', 'too many jobs on files are waiting. Try again when some are done');
  }
  #inLine(job: Running): void {
    this.#open.set(job.id, job);
    this.#last = this.#last.then(() => this.#turn(job));
  }

  /**
   * The owner has had the word: a blacking out is painted, or the file that came back is looked at. It goes on from what lies in
   * the folder of the job, also after a new start of the daemon. Does nothing for a job that is over or at it already.
   */
  async goOn(id: string, route: RouteRow): Promise<void> {
    if (this.#isClosed) throw new XinuError('tool_failed', 'the daemon is ending');
    const row = this.rows.read(id);
    if (row === null || row.state !== 'review' || this.#open.has(id)) return;
    this.#requireRoom();
    const { review, handoff } = row;
    const isAgreed = review?.isAgreed === true;
    if (!isAgreed && handoff?.returned === undefined)
      throw new XinuError('conflict', 'the owner has not said yes to it');
    const folder = placeOf(this.#p.data, id);
    const inputs = row.args.inputs.map((input, i): Input => ({ ...input, file: inputAt(i) }));
    let options = row.args.options;
    try {
      for (const { file, tag } of inputs)
        if (sha256Of(await readIn(folder, file)) !== tag)
          throw new XinuError('conflict', 'the file has changed');
      if (options.kind === 'pdf.redact')
        options = JSON.parse((await readIn(folder, ASKED)).toString('utf8')) as JobOptions;
      if (review !== undefined && !isWhole(row, review))
        throw new XinuError('conflict', 'the list is not the one that the owner has seen');
    } catch (e) {
      const message = e instanceof XinuError ? e.message : 'what it needs is no longer there';
      await this.#letGo(row, {
        state: 'failed',
        fault: { code: 'conflict', message: `${message}. Ask for it again` },
      });
      return;
    }
    // While the files were read somebody may have stopped it, or asked for the same.
    if (this.#open.has(id) || !this.rows.move(id, 'queued')) return;
    const { threadId, runId, labels } = row;
    const job = running(id, { threadId, runId, options, row: route }, { inputs, labels });
    if (review !== undefined) job.agreed = review.places;
    if (handoff !== undefined) job.handoff = handoff;
    this.#inLine(job);
  }

  async #copied(folder: string, files: readonly DocFile[]): Promise<{ inputs: Input[]; labels: Labels }> {
    const inputs: Input[] = [];
    const all: Labels[] = [];
    let size = 0;
    for (const [i, file] of files.entries()) {
      const own = inputAt(i);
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
      inputs.push({ name: plainName(file.name, copy.tag), file: own, tag: copy.tag });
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
    if (job === undefined) return this.letGo(id);
    this.#halt(job, 'stopped');
    return job.over.promise;
  }
  stopRun(runId: string): void {
    for (const job of [...this.#open.values()]) if (job.asked.runId === runId) this.#halt(job, 'stopped');
    for (const row of this.rows.waiting(runId))
      void this.letGo(row.id).catch((e: unknown) => this.#p.log().error('filejob.folder', e));
  }
  /** Nobody waits any more for the word of the owner on it: its card takes no answer, and what it had goes. */
  async letGo(id: string, card: 'expired' | 'superseded' = 'superseded'): Promise<void> {
    const row = this.rows.read(id);
    if (row?.state === 'review' && !this.#open.has(id)) await this.#letGo(row, { state: 'cancelled' }, card);
  }
  async #letGo(
    row: JobRow,
    { state, fault }: { state: 'cancelled' | 'failed'; fault?: JobFault },
    card: 'expired' | 'superseded' = 'superseded',
  ): Promise<void> {
    const own = row.review?.card ?? row.handoff?.card;
    const end = { at: this.#p.clock.now(), ...(fault === undefined ? {} : { fault }) };
    const isEnded = this.rows.end(row.id, state, end, undefined, (t) => closeCard(t, own, card));
    if (!isEnded) return;
    this.#logged(row.id, row.args.options.kind, row.route, state, []);
    await dropFolder(this.#p.data, row.id);
  }
  /** Of the owner's Stop for everything: what only waits for the owner does nothing, and stays. */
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
    const { state, checks = [], ...rest } = end;
    const isEnded = this.rows.end(job.id, state, { at: this.#p.clock.now(), checks, ...rest }, may, (t) => {
      if (state === 'unknown') unknown(t, job.asked.threadId);
      if (job.handoff !== undefined) markChecked(t, job.handoff.card, checks, state === 'done');
    });
    if (!isEnded) return false;
    this.#logged(
      job.id,
      job.asked.options.kind,
      job.handoff === undefined ? 'library' : 'owner',
      state,
      checks,
    );
    this.#open.delete(job.id);
    if (!job.hasBegun) job.over.resolve();
    return true;
  }

  /** The names of its checks, and no word of a file (rule 14). */
  #logged(
    jobId: string,
    kind: JobKind,
    route: JobRow['route'],
    state: string,
    checks: readonly Check[],
  ): void {
    const failed = checks.flatMap((c) => (c.ok === true ? [] : [c.name])).join(', ');
    this.#p.log().info('filejob.ended', { jobId, kind, route, state, failed });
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
      if ('places' in made) return await this.#asks(job, made);
      // What the owner made is held against what was wanted, whatever a row of ours would check of its own work.
      const { bytes, all } = await this.#judged(job, made, job.handoff === undefined ? checks : []);
      signal.throwIfAborted();
      if (all.some((c) => c.ok !== true)) this.#over(job, { state: 'declined', checks: all });
      else await this.#give(job, made, bytes, all);
    } catch (e) {
      await this.#failed(job, e);
    } finally {
      late.cancel();
      if (!job.isKept)
        await dropFolder(this.#p.data, job.id).catch((e: unknown) =>
          this.#p.log().error('filejob.folder', e),
        );
      job.over.resolve();
    }
  }

  /** The places that were found go to the owner, each on the picture of its page (rule 21). Nothing is made yet. */
  async #asks(job: Running, found: Found): Promise<void> {
    const { signal } = job.halt;
    const folder = placeOf(this.#p.data, job.id);
    // A picture of a page is as private as the page (rule 26).
    const labels = { ...job.labels, private: true };
    const pictures: string[] = [];
    for (const { file, sha256 } of found.drawn) {
      signal.throwIfAborted();
      const bytes = await readIn(folder, file);
      if (sha256Of(bytes) !== sha256) throw new XinuError('tool_failed', 'a picture of a page has changed');
      pictures.push(await this.#keep(bytes, 'image/png', labels));
    }
    const mine = new Set([ASKED, ...job.inputs.map((i) => i.file)]);
    for (const name of await readdir(folder))
      if (!mine.has(name)) await rm(join(folder, name), { recursive: true, force: true });
    const row = this.rows.read(job.id);
    if (row === null) throw new XinuError('not_found', 'the conversation is gone');
    signal.throwIfAborted();
    // With no step between the look at the stop and the row, so that one of the two comes first for everybody.
    job.isKept = this.rows.waits(job.id, reviewOf(row.args, found, pictures));
    this.#open.delete(job.id);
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
    const { labels, handoff } = job;
    this.rows.gives(job.id);
    FAULT: await faultAt('job_giving');
    const keep = async (file: string, mediaType: Output['mediaType']): Promise<string> => {
      signal.throwIfAborted();
      return this.#keep(bytes.get(file) ?? Buffer.alloc(0), mediaType, labels);
    };
    const files: Output[] = [];
    for (const { file, ...told } of made.files) {
      const blob = await keep(file, told.mediaType);
      // The card on which it came back shows it already.
      files.push({ blob, ...told, ...(handoff?.card === undefined ? {} : { card: handoff.card }) });
    }
    for (const { file } of made.pictures ?? []) await keep(file, 'image/png');
    FAULT: await faultAt('job_kept');
    const { report, notes = [] } = made;
    const given = { files, notes, ...(report === undefined ? {} : { report }) };
    // In one transaction with the look at the stop, so that one of the two comes first for everybody.
    if (!this.#over(job, { state: 'done', checks, given }, () => !signal.aborted)) signal.throwIfAborted();
    FAULT: await faultAt('job_given');
  }

  async #keep(own: Buffer, mediaType: Output['mediaType'], labels: Labels): Promise<string> {
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    const stream = (async function* () {
      yield own;
    })();
    const about = { maxBytes: own.length, mediaType, origin: originOf(labels), labels };
    return (await this.#p.blobs().put(stream, about)).sha256;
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

  async #carryOut(job: Running): Promise<Made | Found> {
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
    const textsOf = async (file: Input): Promise<string[]> => {
      this.#says(job, 'Reading the file');
      const { pages: all } = (await parsed({ input: fileOf(folder, file) }, { is: 'texts' })).answer;
      if (!isTexts(all)) throw new XinuError('tool_failed', 'the file was read in another form');
      return all;
    };
    const work: JobWork = {
      ...{ options, inputs: job.inputs, folder, signal, maxPages: row.maxPages },
      ...(job.agreed === undefined ? {} : { agreed: job.agreed }),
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
        await putNew(join(folder, name), bytes);
        return sha256Of(bytes);
      },
      write: async (asked, source) => {
        this.#says(job, 'Making the new file');
        const change: Change = asked.op === 'take' && isAltered ? { ...asked, isAltered } : asked;
        const from: Sources =
          source === undefined
            ? sources
            : { input: fileOf(folder, { name: 'made.pdf', file: source, tag: '' }) };
        const done = await parsed(from, { is: 'write', change });
        const { made } = done;
        if (made === undefined) throw new XinuError('tool_failed', 'no file came of it');
        this.#says(job, 'Checking the new file');
        const next: Source = { name: 'made.pdf', copy: (to) => copyOf(made, to) };
        const [problem, answer] = await parsed({ ...from, next }, { is: 'check', change }, done.stated).then(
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
        const all = await textsOf(input);
        read.set(input.file, all.length);
        const count = [...read.values()].reduce((a, b) => a + b, 0);
        if (count > row.maxPages)
          throw new XinuError(
            'too_large',
            `the files have ${count} pages together, and one job takes at most ${row.maxPages}`,
          );
        return all;
      },
      textsOf: (file) => textsOf({ name: basename(file), file, tag: '' }),
      isSigned: async (input) => {
        // The page code says which signatures it leaves out. What it makes of the first page is thrown away.
        const change: Change = { op: 'take', take: [{ input: 0, pages: '1' }], onSigned: 'blank' };
        const { answer } = await parsed({ input: fileOf(folder, input) }, { is: 'write', change });
        const { notes } = answer;
        return Array.isArray(notes) && notes.some((n) => typeof n === 'string' && n.includes(OF_DIGITAL));
      },
      build: async (file) => {
        this.#says(job, 'Making the new file');
        // Nothing that stood on a page becomes a formula.
        return (await documents().editor.build(file, { isUntrusted: true, signal })).bytes;
      },
    };
    if (job.handoff !== undefined) return this.#returned(job, work, job.handoff);
    const kinds = { ...KINDS, ...this.#p.kinds };
    // Each kind gets the options of its own schema, which were held against it before the job was there.
    return (kinds[options.kind] as (job: JobWork) => Promise<Made | Found>)(work);
  }

  /** The file that the owner has made, with what the checker of the kind says of it (rule 29). */
  async #returned(job: Running, work: JobWork, { app, returned }: Handoff): Promise<Made> {
    if (returned === undefined) throw new XinuError('conflict', 'no file was given back');
    const { kind } = job.asked.options;
    const [mediaType, ending] = typeOf(returned.name, kind);
    this.#says(job, 'Looking at the file that you gave back');
    const parts: Uint8Array[] = [];
    for await (const part of this.#p.blobs().open(returned.blob)) parts.push(part);
    const file = `${RETURNED}${ending}`;
    const sha256 = await work.put(file, Buffer.concat(parts));
    const checks = await checkReturned(work, file);
    const isDraft = DRAFTS.includes(kind);
    return {
      files: [{ name: returned.name, file, sha256, mediaType, ...(isDraft ? { note: DRAFT_NOTE } : {}) }],
      checks: checks ?? [],
      notes: [
        `${madeBy(app)}.`,
        ...(checks === null
          ? ['Xinu Bot has no check for such a file, so nobody but the owner has looked at it.']
          : []),
      ],
    };
  }

  /** What an earlier daemon has left: nothing of it goes on, and its worker ends before a new job begins (rule 12). */
  async recover(): Promise<void> {
    const all = this.rows.left();
    const at = this.#p.clock.now();
    // What waits for the owner goes on waiting, as long as its run does and its folder is there.
    const there = await readdir(placeOf(this.#p.data)).catch((): string[] => []);
    const kept = new Set(
      all.flatMap((r) =>
        r.state === 'review' && there.includes(r.id) && this.rows.isWanted(r) ? [r.id] : [],
      ),
    );
    const [left, folders] = [all.filter((r) => !kept.has(r.id)), there.filter((id) => !kept.has(id))];
    for (const { id, isGiving, threadId, review, handoff } of left)
      if (isGiving) this.rows.end(id, 'unknown', { at }, undefined, (t) => unknown(t, threadId));
      else
        this.rows.end(id, 'failed', { at, fault: ENDED }, undefined, (t) =>
          closeCard(t, review?.card ?? handoff?.card, 'superseded'),
        );
    if (left.length + folders.length === 0) return;
    this.#last = this.#last.then(async () => {
      for (const { id } of left) await this.#p.docs.cancel(id);
      for (const id of folders) await dropFolder(this.#p.data, id);
    });
    this.#last = this.#last.catch((e: unknown) => this.#p.log().error('filejob.recover', e));
  }

  /** Folders whose rows a purge has taken. */
  async tidy(): Promise<void> {
    this.rows.tidy(this.#p.clock.now());
    for (const id of await readdir(placeOf(this.#p.data)).catch(() => []))
      if (!this.#open.has(id) && this.rows.read(id) === null) await dropFolder(this.#p.data, id);
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    for (const job of [...this.#open.values()]) this.#halt(job, 'ending');
    await this.#last;
  }
}

const inputAt = (i: number): string => `input-${i + 1}`;
/** The options as they are kept: what has to go stands in the folder of the job alone, and goes with it (rule 26). */
const told = (options: JobOptions): JobOptions =>
  options.kind === 'pdf.redact' ? { ...options, targets: [] } : options;
const running = (
  id: string,
  { threadId, runId, options, row }: Running['asked'],
  { inputs, labels }: { inputs: Input[]; labels: Labels },
): Running => ({
  ...{ id, asked: { threadId, runId, options, row }, inputs, labels },
  ...{ halt: new AbortController(), why: null, hasBegun: false, isKept: false },
  ...{ isOut: false, line: 'Waiting for another job on files', hears: new Set() },
  over: Promise.withResolvers<void>(),
});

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
/** By the ending of a draft or of what came back for one. Everything else here is a PDF, whatever it is called. */
const fileOf = (folder: string, { name, file }: Input): Source => ({
  name: /\.(?:docx|xlsx)$/.test(file) ? basename(file) : /\.pdf$/i.test(name) ? name : `${name}.pdf`,
  copy: async (to) => copyOf(await readWholeOf(join(folder, file)), to),
});
async function readWholeOf(path: string): Promise<Buffer> {
  // A link that a step has left is not followed.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  return file.readFile().finally(() => file.close());
}
async function putNew(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  await file.writeFile(bytes).finally(() => file.close());
}
async function copyOf(bytes: Buffer, to: string): Promise<{ tag: string; size: number }> {
  await putNew(to, bytes);
  return { tag: sha256Of(bytes), size: bytes.length };
}
/** What a file that came back is, by what its job takes. */
function typeOf(name: string, kind: JobKind): [Output['mediaType'], string] {
  if (kind === 'pdf.to_word') return [WORD, '.docx'];
  if (kind === 'pdf.to_workbook') return [WORKBOOK, '.xlsx'];
  return /\.png$/i.test(name) ? ['image/png', '.png'] : ['application/pdf', ''];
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
