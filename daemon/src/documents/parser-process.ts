import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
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
import { DocFault, ENTRY_CAPS, FAULT_CODES, type FaultCode, KINDS, PARSER_LIMITS } from './limits.ts';
import type { EntryDraft } from './entries.ts';
import type { Ask, Entries, Parsed } from './parse.ts';
import { INPUT, REQUEST, type Request } from './request.ts';

/** The bundler puts them beside the daemon. */
const BUNDLED = join(import.meta.dirname, 'parser.mjs');
const LETTERS = 'cmaps';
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
  copy(to: string): Promise<{ tag: string; size: number }>;
}
export interface Answered {
  tag: string;
  size: number;
  kind: string;
  answer: JsonObject;
  entries?: Entries;
  used: Used;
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
  const root = realpathSync.native(join(import.meta.dirname, '..', '..', '..'));
  const [source, modules] = [join(root, 'daemon', 'src'), 'node_modules'];
  return {
    bundle: null,
    start: join(source, 'documents', 'parser.ts'),
    files: [join(root, 'package.json'), join(root, 'daemon', 'package.json')],
    folders: [source, join(root, 'daemon', modules), join(root, modules)],
  };
}
/** The maps of the letters are many files, and only a PDF needs them. */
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
    o: { ask: Ask; withEntries: boolean; isUrgent: boolean; signal: AbortSignal },
  ): Promise<Answered> {
    await this.#turn(o.isUrgent, o.signal);
    try {
      return await this.#read(source, o);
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

  async #read(source: Source, o: { ask: Ask; withEntries: boolean; signal: AbortSignal }): Promise<Answered> {
    const sandbox = await this.#p.sandbox();
    if (!(await sandbox.available())) throw unavailable();
    const place = join(this.#p.folder, PLACE, randomUUID());
    mkdirSync(join(place, 'tmp'), { recursive: true, mode: 0o700 });
    // The sandbox judges real paths only.
    const folder = realpathSync.native(place);
    try {
      const input = join(folder, INPUT);
      const { tag, size } = await source.copy(input);
      if (o.signal.aborted) throw stopped();
      const today = new Date(this.#p.clock.now()).toISOString().slice(0, 10);
      const request: Request = { name: source.name, tag, withEntries: o.withEntries, today, ask: o.ask };
      writeFileSync(join(folder, REQUEST), JSON.stringify(request), { mode: 0o600 });
      const result = await this.#run(sandbox, folder, o.signal);
      // The stop can come once it has ended. Nobody asks for it any more then, and nothing is noted of it.
      if (o.signal.aborted) throw stopped();
      try {
        return { tag, size, ...said(result, this.#limits()), used: result.used };
      } catch (e) {
        if (e instanceof DocFault) throw new Unread(e, tag);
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

  #run(sandbox: SandboxRunner, folder: string, signal: AbortSignal): Promise<JobResult> {
    const { bundle, start, files, folders } = this.#p.program ?? ours();
    const limits = this.#limits();
    const own = join(folder, 'parser.mjs');
    if (bundle !== null) copyFileSync(bundle, own, constants.COPYFILE_FICLONE);
    const letters = join(folder, LETTERS);
    if (bundle !== null && mayBePdf(join(folder, INPUT)))
      cpSync(join(dirname(bundle), LETTERS), letters, { recursive: true, mode: constants.COPYFILE_FICLONE });
    const commandFile = join(folder, 'command');
    // What it complains of can hold text of the file, so nobody reads it.
    writeFileSync(
      commandFile,
      `exec node --max-old-space-size=${HEAP_MB} ${quoted(start)} 2>/dev/null </dev/null\n`,
      { mode: 0o600 },
    );
    const scratch = join(folder, 'tmp');
    const input = join(folder, INPUT);
    const run = sandbox.run(
      {
        ...{ folder, commandFile, cwd: folder, env: { ...ENV, HOME: scratch, TMPDIR: `${scratch}/` } },
        reach: {
          readFiles: [folder, input, join(folder, REQUEST), ...(bundle === null ? files : [own])],
          ...{
            readRoots: bundle === null ? folders : [letters],
            writeRoots: [scratch],
            noStart: [input],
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

const stopped = (): XinuError => new XinuError('tool_failed', 'the reading of a document was stopped');
const unavailable = (): XinuError =>
  new XinuError(
    'sandbox_unavailable',
    'documents cannot be read now, because the sandbox that keeps a dangerous file away from everything else does not hold on this Mac',
  );

const MB = 1024 * 1024;
const over = (what: string): DocFault => new DocFault('too_large', `the file was not read: ${what}`);

/** What the parser has said, or why it said nothing. A process that read a hostile file is not believed. */
function said({ status, limit, exitCode, output }: JobResult, most: ParserLimits): Parsed {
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
  return believed(readFileSync(output, 'utf8'));
}

const failed = (why: string): XinuError =>
  new XinuError('tool_failed', `the parser failed on this document (${why}). Nothing else is touched`);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** An answer to a model is far smaller; this only stops one that is no answer of ours. */
const MOST_ANSWER = 64 * 1024;
const MOST_WORDS = 1000;

function believed(text: string): Parsed {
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
  if (JSON.stringify(answer).length > MOST_ANSWER) throw failed('answer');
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
