import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { JobResult, SandboxRunner, Used } from '../tools/shell/runner.ts';
import { packagesOf } from '../tools/shell/runtime.ts';
import { DocFault, ENTRY_CAPS, FAULT_CODES, type FaultCode, KINDS, LIMITS, PARSER_LIMITS } from './limits.ts';
import type { EntryDraft } from './entries.ts';
import type { Ask, Entries, Parsed } from './parse.ts';
import {
  type Asked,
  type Given,
  INPUTS,
  type InputName,
  MADE,
  REQUEST,
  type Request,
  STATED,
} from './request.ts';
import { gaveUp } from './gave-up.ts';
import type { Stated, Work } from './work.ts';

/** The bundler puts them beside the daemon. */
const BUNDLED = join(import.meta.dirname, 'parser.mjs');
const OF_PDF = ['cmaps', 'wasm', 'standard_fonts'];
/** A run of a workspace has a folder `jobs`, and the start of the daemon ends and clears what lies in one. */
const PLACE = join('workspaces', '.documents', 'jobs');
/** The heap ends in good order a little before the process is ended from outside. */
const HEAP_MB = 440;
/** The program, and the one of the system that waits for it to tell what it took. */
const PROCESSES = 4;
/** What a runtime of its own leaves behind when it finds no more memory. */
const NO_MEMORY = new Set([133, 134]);
const ENV = { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TZ: 'UTC' };

/** Bytes that are read once, into a file of ours, so that what is read is what was hashed. */
export interface Source {
  name: string;
  copy: (to: string) => Promise<{ tag: string; size: number }>;
  form?: Given['form'];
}
/** The words of scanned pages that are known of the bytes with this digest (L48b). */
export type ScansOfFile = (tag: string) => Record<number, string>;
export interface Answered {
  tag: string;
  /** Of the second file. */
  otherTag?: string;
  size: number;
  kind: string;
  answer: JsonObject;
  entries?: Entries;
  used: Used;
}
export type Sources = Partial<Record<InputName, Source>>;
/** What a piece of work gave: the new file in memory, so that what is checked is what is published. */
export interface Worked {
  tags: Partial<Record<InputName, string>>;
  kind: string;
  answer: JsonObject;
  made?: Buffer;
  stated?: Stated;
}
/** A file that could not be read, with the digest by which its labels are found. */
export class Unread extends Error {
  readonly fault: DocFault;
  readonly tag: string;
  constructor(fault: DocFault, tag: string) {
    super('a document was not read');
    this.name = 'Unread';
    this.fault = fault;
    this.tag = tag;
  }
}

/** The program to run and what it may read beside its own folder. */
export interface Program {
  /** Copied into the folder of the job, for the app that ships is closed to every sandbox. */
  bundle: string | null;
  start: string;
  files: string[];
  folders: string[];
}
function ours(): Program {
  if (existsSync(BUNDLED)) return { bundle: BUNDLED, start: './parser.mjs', files: [], folders: [] };
  return fromSource(realpathSync.native(join(import.meta.dirname, '..', '..', '..')));
}
/** The program of a checkout that nobody has built. */
export function fromSource(root: string): Program {
  const source = join(root, 'daemon', 'src');
  return {
    bundle: null,
    start: join(source, 'documents', 'parser.ts'),
    files: [join(root, 'package.json'), join(root, 'daemon', 'package.json')],
    folders: [source, join(root, 'daemon', 'node_modules'), packagesOf(root)],
  };
}
/** The maps of the letters are many files, and only a PDF needs them and the readers of scans. */
function mayBePdf(path: string): boolean {
  const file = openSync(path, 'r');
  try {
    const head = Buffer.alloc(1024);
    return head.subarray(0, readSync(file, head)).includes('%PDF-');
  } finally {
    closeSync(file);
  }
}
const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;

export type ParserLimits = { [K in keyof typeof PARSER_LIMITS]: number };
export interface ParserParts {
  /** The data folder. */
  folder: string;
  clock: Clock;
  sandbox: () => SandboxRunner | Promise<SandboxRunner>;
  /** Whether an edit of ours set the flag for a full calculation in the file with this digest. */
  isOurFlag?: (tag: string) => boolean;
  /** A parser ended without an answer. `why`: the kind of the error or how the process ended, and nothing of the file. */
  onNoAnswer?: (why: string, at: 'read' | Work['is']) => void;
  /** For tests: another program than ours, and limits that are reached sooner. */
  program?: Program;
  limits?: Partial<ParserLimits>;
}

interface Waiting {
  isUrgent: boolean;
  go: () => void;
}

/** Reads files one at a time, each in a process of its own that has nothing but this file (L45, rule 1). */
export class ParserProcess {
  readonly #p: ParserParts;
  readonly #waiting: Waiting[] = [];
  #isBusy = false;

  constructor(p: ParserParts) {
    this.#p = p;
  }

  /** `isUrgent`: somebody waits for the answer. Throws `Unread` for a file that cannot be read or is over a limit. */
  async ask(
    source: Source,
    o: {
      ask: Ask;
      withEntries: boolean;
      isUrgent: boolean;
      signal: AbortSignal;
      other?: Source;
      scans?: ScansOfFile;
    },
  ): Promise<Answered> {
    const { ask, withEntries, isUrgent, signal, other, scans } = o;
    const files = { input: source, ...(other === undefined ? {} : { other }) };
    const got = await this.#job(
      files,
      { ask, withEntries },
      { isUrgent, signal, mostAnswer: MOST_ANSWER, ...(scans === undefined ? {} : { scans }) },
    );
    const { tag, size } = got.files.input ?? { tag: '', size: 0 };
    const { other: second } = got.files;
    return {
      ...got.said,
      tag,
      size,
      used: got.used,
      ...(second === undefined ? {} : { otherTag: second.tag }),
    };
  }

  /** Changes a file, makes a new one, or checks what another process has made. Somebody always waits for it. */
  async work(files: Sources, o: { work: Work; stated?: Stated; signal: AbortSignal }): Promise<Worked> {
    const { work, stated, signal } = o;
    const request = { work, ...(stated === undefined ? {} : { stated }) };
    const got = await this.#job(files, request, { isUrgent: true, signal, mostAnswer: MOST_WORK });
    const { kind, answer } = got.said;
    const tags = Object.fromEntries(Object.entries(got.files).map(([name, f]) => [name, f.tag]));
    return { tags, kind, answer, ...got.left };
  }

  async #job(files: Sources, asked: Asked, o: JobOptions): Promise<JobSaid> {
    await this.#turn(o.isUrgent, o.signal);
    try {
      return await this.#read(files, asked, o);
    } finally {
      this.#isBusy = false;
      this.#next();
    }
  }

  #turn(isUrgent: boolean, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = (): void => {
        const at = this.#waiting.indexOf(mine);
        if (at >= 0) this.#waiting.splice(at, 1);
        reject(stopped());
      };
      const mine: Waiting = {
        isUrgent,
        go: () => {
          signal.removeEventListener('abort', stop);
          resolve();
        },
      };
      if (signal.aborted) return reject(stopped());
      signal.addEventListener('abort', stop, { once: true });
      this.#waiting.push(mine);
      this.#next();
    });
  }
  #next(): void {
    if (this.#isBusy || this.#waiting.length === 0) return;
    const urgent = this.#waiting.findIndex((w) => w.isUrgent);
    const [first] = this.#waiting.splice(Math.max(urgent, 0), 1);
    this.#isBusy = true;
    first?.go();
  }

  async #read(sources: Sources, asked: Asked, { signal, mostAnswer, scans }: JobOptions): Promise<JobSaid> {
    const sandbox = await this.#p.sandbox();
    if (!(await sandbox.available())) throw unavailable();
    const place = join(this.#p.folder, PLACE, randomUUID());
    mkdirSync(join(place, 'tmp'), { recursive: true, mode: 0o700 });
    // The sandbox judges real paths only.
    const folder = realpathSync.native(place);
    try {
      const files: JobSaid['files'] = {};
      const given: Partial<Record<InputName, Given>> = {};
      for (const name of NAMES) {
        const source = sources[name];
        if (source === undefined) continue;
        const copy = await source.copy(join(folder, INPUTS[name]));
        files[name] = copy;
        const isOurs = this.#p.isOurFlag?.(copy.tag) === true;
        given[name] = {
          ...{ name: source.name, tag: copy.tag, ...(isOurs ? { hasOwnFlag: true } : {}) },
          ...(source.form === undefined ? {} : { form: source.form }),
        };
      }
      if (signal.aborted) throw stopped();
      const today = new Date(this.#p.clock.now()).toISOString().slice(0, 10);
      const request: Request = { files: given, today, ...withWords(asked, scans, files.input?.tag) };
      writeFileSync(join(folder, REQUEST), JSON.stringify(request), { mode: 0o600 });
      const result = await this.#run(sandbox, folder, Object.keys(files) as InputName[], signal);
      // The stop can come once it has ended. Nobody asks for it any more then, and nothing is noted of it.
      if (signal.aborted) throw stopped();
      try {
        const told = said(result, this.#limits(), mostAnswer);
        const left = 'work' in asked && asked.work.is === 'write' ? leftIn(folder) : {};
        return { files, said: told, left, used: result.used };
      } catch (e) {
        if (e instanceof NoAnswer) this.#p.onNoAnswer?.(e.message, 'ask' in asked ? 'read' : asked.work.is);
        const fault = e instanceof NoAnswer ? gaveUp(asked) : e;
        if (fault instanceof DocFault) throw new Unread(fault, files.input?.tag ?? '');
        throw e;
      }
    } finally {
      if (sandbox.isAlive(folder)) sandbox.leave(folder);
      else rmSync(folder, { recursive: true, force: true });
    }
  }

  #limits(): ParserLimits {
    return { ...PARSER_LIMITS, ...this.#p.limits };
  }

  #run(
    sandbox: SandboxRunner,
    folder: string,
    names: readonly InputName[],
    signal: AbortSignal,
  ): Promise<JobResult> {
    const { bundle, start, files, folders } = this.#p.program ?? ours();
    const limits = this.#limits();
    const own = join(folder, 'parser.mjs');
    if (bundle !== null) copyFileSync(bundle, own, constants.COPYFILE_FICLONE);
    const inputs = names.map((n) => join(folder, INPUTS[n]));
    const ofPdf = OF_PDF.map((name) => join(folder, name));
    if (bundle !== null && inputs.some(mayBePdf))
      for (const [i, to] of ofPdf.entries())
        cpSync(join(dirname(bundle), OF_PDF[i] ?? ''), to, {
          ...{ recursive: true, mode: constants.COPYFILE_FICLONE },
        });
    const commandFile = join(folder, 'command');
    // What it complains of can hold text of the file, so nobody reads it.
    writeFileSync(
      commandFile,
      `exec node --max-old-space-size=${HEAP_MB} ${quoted(start)} 2>/dev/null </dev/null\n`,
      { mode: 0o600 },
    );
    const scratch = join(folder, 'tmp');
    const run = sandbox.run(
      {
        ...{ folder, commandFile, cwd: folder, env: { ...ENV, HOME: scratch, TMPDIR: `${scratch}/` } },
        reach: {
          readFiles: [folder, ...inputs, join(folder, REQUEST), ...(bundle === null ? files : [own])],
          ...{
            readRoots: bundle === null ? folders : ofPdf,
            writeRoots: [scratch],
            noStart: inputs,
            noRead: [],
          },
        },
        limits: {
          ...{ timeoutMs: limits.timeoutMs, cpuMs: limits.cpuMs },
          ...{ lookMs: limits.lookMs, peekMs: limits.peekMs, isPeakBound: true },
          ...{ memoryBytes: limits.memoryBytes, writtenBytes: limits.scratchBytes },
          ...{ outputBytes: limits.answerBytes, processes: PROCESSES },
        },
      },
      signal,
    );
    // It only reads, so it does not matter that it had begun.
    return run.catch((e: unknown) => {
      throw e instanceof XinuError && e.code === 'outcome_unknown' ? unavailable() : e;
    });
  }
}

interface JobOptions {
  isUrgent: boolean;
  signal: AbortSignal;
  mostAnswer: number;
  scans?: ScansOfFile;
}
/** The question with the words of the scanned pages, for one that reads the text of the file. */
function withWords(asked: Asked, scans: ScansOfFile | undefined, tag: string | undefined): Asked {
  if (scans === undefined || tag === undefined || !('ask' in asked)) return asked;
  const { ask } = asked;
  return ask.op === 'read' || ask.op === 'index' ? { ...asked, ask: { ...ask, scans: scans(tag) } } : asked;
}
interface JobSaid {
  files: Partial<Record<InputName, { tag: string; size: number }>>;
  said: Parsed;
  left: Pick<Worked, 'made' | 'stated'>;
  used: Used;
}
const MB = 1024 * 1024;
const MOST_STATED = 32 * MB;
const NAMES = Object.keys(INPUTS) as InputName[];

/** The new file and what its writer says of it. A link that a hostile file made its process put there is not followed. */
function leftIn(folder: string): JobSaid['left'] {
  const read = (path: string, most: number): Buffer => {
    const file = openSync(
      join(folder, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const { size } = fstatSync(file);
      if (!fstatSync(file).isFile() || size > most) throw failed('left');
      return readFileSync(file);
    } finally {
      closeSync(file);
    }
  };
  if (!existsSync(join(folder, MADE))) throw failed('nothing made');
  const made = read(MADE, LIMITS.placeBytes);
  if (!existsSync(join(folder, STATED))) return { made };
  // It is handed on to the process that checks the work, and nothing of it is used here.
  return { made, stated: JSON.parse(read(STATED, MOST_STATED).toString('utf8')) as Stated };
}

const stopped = (): XinuError => new XinuError('tool_failed', 'the reading of a document was stopped');
const unavailable = (): XinuError =>
  new XinuError(
    'sandbox_unavailable',
    'documents cannot be read now, because the sandbox that keeps a dangerous file away from everything else does not hold on this Mac',
  );

const over = (what: string): DocFault => new DocFault('too_large', `the file was not read: ${what}`);

/** What the parser has said, or why it said nothing. A process that read a hostile file is not believed. */
function said(
  { status, limit, exitCode, output }: JobResult,
  most: ParserLimits,
  mostAnswer: number,
): Parsed {
  const { timeoutMs, cpuMs, memoryBytes, scratchBytes, answerBytes } = most;
  const memory = `it needs more than ${memoryBytes / MB} MB of memory`;
  switch (limit) {
    case 'time':
      throw new DocFault(
        'timeout',
        `the file was not read: it takes longer than ${timeoutMs / 1000} seconds`,
      );
    case 'cpu':
      throw new DocFault(
        'timeout',
        `the file was not read: it needs more than ${cpuMs / 1000} seconds of work`,
      );
    case 'memory':
      throw over(memory);
    case 'disk':
      throw over(`it needs more than ${scratchBytes / MB} MB on the disk`);
    case 'output':
    case 'processes':
      throw failed(limit);
    case undefined:
  }
  if (status === 'cancelled') throw stopped();
  if (status === 'exited' && NO_MEMORY.has(exitCode ?? 0)) throw over(memory);
  if (status !== 'exited' || exitCode !== 0) throw failed(`${status} ${exitCode ?? ''}`.trim());
  if (statSync(output).size > answerBytes) throw failed('output');
  return believed(readFileSync(output, 'utf8'), mostAnswer);
}

/** Why a parser gave no answer, for the log. Whoever has asked is told what that means for the file (`gaveUp`). */
class NoAnswer extends Error {}
const failed = (why: string): NoAnswer => new NoAnswer(why);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** An answer to a model is far smaller; this only stops one that is no answer of ours. */
const MOST_ANSWER = 64 * 1024;
/** An edit names up to 2,000 cells with what they held, for the daemon and not for a model. */
const MOST_WORK = 4 * MB;
const MOST_WORDS = 1000;

function believed(text: string, mostAnswer: number): Parsed {
  let line: unknown;
  try {
    line = JSON.parse(text);
  } catch {
    throw failed('no answer');
  }
  if (!isObject(line)) throw failed('no answer');
  const { ok, fault } = line;
  if (isObject(fault)) {
    const code = FAULT_CODES.find((c) => c === fault['code']) satisfies FaultCode | undefined;
    const { message } = fault;
    if (code !== undefined && typeof message === 'string')
      throw new DocFault(code, message.slice(0, MOST_WORDS));
  }
  if (!isObject(ok) || !isObject(ok['answer'])) {
    const kind = line['failed'];
    throw failed(typeof kind === 'string' && /^[A-Za-z]{1,40}$/.test(kind) ? kind : 'no answer');
  }
  const { answer, entries } = ok;
  const kind = KINDS.find((k) => k === ok['kind']);
  if (kind === undefined) throw failed('kind');
  if (JSON.stringify(answer).length > mostAnswer) throw failed('answer');
  const found = isObject(entries) ? entriesOf(entries) : null;
  return { kind, answer: answer as JsonObject, ...(found === null ? {} : { entries: found }) };
}

function entriesOf({ entries, isWhole }: Record<string, unknown>): Entries {
  const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.length <= most;
  const all = Array.isArray(entries) ? (entries as unknown[]) : [];
  const good = all.slice(0, ENTRY_CAPS.entries).filter((e): e is EntryDraft => {
    if (!isObject(e)) return false;
    return isText(e['at'], 200) && isText(e['title'], 400) && isText(e['text'], ENTRY_CAPS.each);
  });
  return { entries: good, isWhole: isWhole === true && good.length === all.length };
}
