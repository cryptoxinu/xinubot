import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import { jobEnvironment } from '../tools/shell/developer.ts';
import { JOB_LIMITS, type SandboxRunner } from '../tools/shell/runner.ts';
import { StepFailed } from './failed.ts';
import type { Draft, Step } from './manifest.ts';
import { pinText } from './pin.ts';
import { PICTURE_BYTES } from './png.ts';
import { RESULT_BYTES, type StepInput } from './result.ts';
import { MAX_VIEW_BYTES } from '../views/check.ts';

const SECONDS = 30;
const MEMORY_MB = 256;
const MB = 1024 ** 2;
const OUTPUT_BYTES = 64 * 1024;
const LOG_CHARS = 4000;
/** Somebody has tapped and waits. */
const CODE_SECONDS = 5;
const TEST_SECONDS = 120;
/** A test has the same clock always, so that it says today what it said when it was written. */
const TEST_NOW = Date.UTC(2026, 0, 1);

export interface Page {
  url: string;
  text: string;
  /** Where it was read, when its site has sent on. */
  readAt?: string;
}
/** What a step has written: its result, and the pages and pictures of a system that has pages, by their names. */
export interface Written {
  raw: string;
  pages: Record<string, string>;
  pictures: Record<string, Buffer>;
}
/** With the digests that say of what it was made. */
export interface StepRan extends Written {
  log: string;
  inputSha: string;
  resultSha: string;
}
interface Work {
  id: string;
  files: Readonly<Record<string, string>>;
  now: number;
  seed: string;
  commands: readonly (readonly string[])[];
  seconds: number;
  memoryMb: number;
}
interface RunnerParts {
  /** Once the sandbox has shown whether it holds. */
  sandbox: () => Promise<SandboxRunner | null>;
  /** Below the workspaces, where a start looks for what a crash left at work. */
  folder: string;
  developer: string | null;
}
const quoted = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** Runs the code of a system in the sandbox: no network, no file of anybody, and a clock that stands still. */
export class StepRunner {
  readonly #o: RunnerParts;
  constructor(o: RunnerParts) {
    this.#o = o;
  }

  /** The path at which a step finds the text of each address. */
  static pagesOf(urls: readonly string[]): Record<string, string> {
    return Object.fromEntries(urls.map((url, i) => [url, `in/pages/${i + 1}.txt`]));
  }

  /**
   * Runs a step twice, in two folders, with the very same input. A result that is another the second time depends on
   * something that nobody can look up again, so it is a failure and none of it is kept.
   */
  async step(
    o: { id: string; draft: Draft; step: Step; input: StepInput; pages: readonly Page[] },
    signal: AbortSignal,
  ): Promise<StepRan> {
    const { step, input, pages, draft } = o;
    const where = StepRunner.pagesOf(pages.map((p) => p.url));
    const text = JSON.stringify(input);
    const texts = {
      'in/input.json': text,
      ...Object.fromEntries(pages.map((p) => [where[p.url] ?? '', p.text])),
    };
    const inputSha = sha256Hex(JSON.stringify(texts));
    const ran = await this.#twice(
      {
        ...{
          id: o.id,
          files: { ...draft.files, ...texts },
          now: input.now,
          seed: inputSha,
          commands: step.run,
        },
        ...{ seconds: step.timeoutSeconds ?? SECONDS, memoryMb: step.memoryMb ?? MEMORY_MB },
      },
      draft.system.pages !== undefined,
      signal,
    );
    return { ...ran.found, log: ran.log, inputSha, resultSha: ran.resultSha };
  }

  /** The same for a program that is no step of a system: its input is what whoever wrote it agreed on, and no clock. */
  async code(
    o: { id: string; files: Readonly<Record<string, string>>; entry: string; input: Json },
    signal: AbortSignal,
  ): Promise<string> {
    const text = JSON.stringify(o.input);
    const files = { ...o.files, 'in/input.json': text };
    const work = {
      ...{ id: o.id, files, now: TEST_NOW, seed: sha256Hex(text), commands: [['node', o.entry]] },
      ...{ seconds: CODE_SECONDS, memoryMb: MEMORY_MB / 2 },
    };
    return (await this.#twice(work, false, signal)).found.raw;
  }

  async #twice(
    work: Work,
    hasPages: boolean,
    signal: AbortSignal,
  ): Promise<{ found: Written; log: string; resultSha: string }> {
    const both = await Promise.allSettled(
      ['a', 'b'].map((x) =>
        this.#run({ ...work, id: `${work.id}-${x}` }, signal, (at) => readWritten(at, hasPages)),
      ),
    );
    const [first, second] = both.map((x) => {
      if (x.status === 'rejected') throw x.reason;
      return x.value;
    });
    if (first === undefined || second === undefined) throw new StepFailed('it did not run', 'exit');
    const resultSha = shaOf(first.found);
    if (resultSha !== shaOf(second.found))
      throw new StepFailed(
        'the same input gave two results. A step uses only its input: no path, no order that chance decides',
        ...(['not_repeatable', first.log] as const),
      );
    return { ...first, resultSha };
  }

  /** Runs the tests, and says how many there were. A file without a test counts for nothing. */
  async tests(
    o: { id: string; draft: Pick<Draft, 'files'>; files: readonly string[] },
    signal: AbortSignal,
  ): Promise<number> {
    const { found } = await this.#run(
      {
        ...{ id: o.id, files: o.draft.files, now: TEST_NOW, seed: sha256Hex('tests') },
        commands: o.files.map((f) => ['node', f]),
        ...{ seconds: TEST_SECONDS, memoryMb: 2 * MEMORY_MB },
      },
      signal,
      (_, log) => log,
      ['--test-reporter=tap'],
    );
    return [...found.matchAll(/^# pass (\d+)$/gm)].reduce((sum, [, n]) => sum + Number(n), 0);
  }

  async #run<T>(
    w: Work,
    signal: AbortSignal,
    read: (work: string, log: string) => T,
    flags: readonly string[] = [],
  ): Promise<{ found: T; log: string }> {
    const sandbox = await this.#o.sandbox();
    if (sandbox === null || !(await sandbox.available()))
      throw new XinuError(
        'sandbox_unavailable',
        'systems do not run, because the sandbox does not hold here',
      );
    mkdirSync(this.#o.folder, { recursive: true, mode: 0o700 });
    // The sandbox knows a folder by its real name only, and the data folder can lie behind a link.
    const folder = join(realpathSync.native(this.#o.folder), 'jobs', w.id);
    const work = join(folder, 'work');
    try {
      for (const d of ['src', 'tests', 'in/pages', 'out/pages', 'tmp'])
        mkdirSync(join(work, d), { recursive: true, mode: 0o700 });
      const pin = pinText({ now: w.now, seed: Number.parseInt(w.seed.slice(0, 8), 16) });
      for (const [path, text] of Object.entries({ ...w.files, 'pin.mjs': pin })) {
        const file = join(work, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text, { mode: 0o600 });
        // The time of a file is one more clock.
        utimesSync(file, w.now / 1000, w.now / 1000);
      }
      const node = [
        ...['node', '--no-warnings', '--permission', `--max-old-space-size=${w.memoryMb}`],
        ...[`--allow-fs-read=${work}/`, `--allow-fs-write=${work}/out/`, `--import=${join(work, 'pin.mjs')}`],
        ...flags,
      ];
      const commandFile = join(folder, 'command');
      const lines = w.commands.map(
        ([, ...rest]) => `${[...node, ...rest].map(quoted).join(' ')} 2>&1 || exit $?\n`,
      );
      writeFileSync(commandFile, lines.join(''), { mode: 0o600 });
      const env = {
        ...jobEnvironment(join(work, 'tmp'), this.#o.developer),
        TZ: 'UTC',
        UV_THREADPOOL_SIZE: '2',
      };
      const result = await sandbox.run(
        {
          ...{ folder, commandFile, cwd: work, background: true, env },
          reach: { readFiles: [], readRoots: [], writeRoots: [work], noStart: [], noRead: [] },
          limits: {
            ...JOB_LIMITS,
            ...{ timeoutMs: w.seconds * 1000, outputBytes: OUTPUT_BYTES },
            // The runtime itself needs some beside what the code holds.
            ...{ memoryBytes: (w.memoryMb + MEMORY_MB) * MB, writtenBytes: 64 * MB },
          },
        },
        signal,
      );
      const log = readFileSync(result.output, 'utf8')
        .replaceAll(`file://${work}/`, '')
        .replaceAll(`${work}/`, '');
      const kept = log.length > LOG_CHARS ? `…${log.slice(-LOG_CHARS)}` : log;
      if (result.status === 'cancelled')
        throw new XinuError('timeout', 'it was stopped', { reason: 'cancelled' });
      if (result.status === 'timed_out') throw new StepFailed('it took too long', 'timeout', kept);
      if (result.limit !== undefined)
        throw new StepFailed(`it went over its limit of ${result.limit}`, result.limit, kept);
      if (result.exitCode !== 0)
        throw new StepFailed(`its code ended with an error: ${lastLines(kept)}`, 'exit', kept);
      return { found: read(work, log), log: kept };
    } finally {
      if (sandbox.isAlive(folder)) sandbox.leave(folder);
      else rmSync(folder, { recursive: true, force: true });
    }
  }
}
/** The way through the code of the runtime says nothing, and would push out the sentence that names what was wrong. */
const IS_STACK = /^\s+at |^Node\.js v/;
const lastLines = (log: string): string =>
  log
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '' && !IS_STACK.test(line))
    .slice(-12)
    .join('\n')
    .slice(-1500);

const MOST_PICTURES = 12;
const PAGE = /^([a-z0-9]{1,20})\.json$/;
const PICTURE = /^[a-z0-9][a-z0-9_.-]{0,59}\.png$/;

/** A plain file in a plain folder: a link in the place of either could lead anywhere. Null: there is none. */
function readPlain(work: string, folder: string, name: string, most: number): Buffer | null {
  const at = join(work, folder);
  if (!existsSync(at) || realpathSync.native(at) !== at)
    throw new StepFailed(`${folder} is no folder of its own any more`, 'output');
  const file = join(at, name);
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (s?.isFile() !== true) return null;
  if (s.size > most)
    throw new StepFailed(`${folder}/${name} is larger than ${Math.round(most / 1024)} KB`, 'output');
  return readFileSync(file);
}
const namesIn = (folder: string): string[] =>
  lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true ? readdirSync(folder).sort() : [];

function readWritten(work: string, hasPages: boolean): Written {
  const raw = readPlain(work, 'out', 'result.json', RESULT_BYTES);
  if (raw === null) throw new StepFailed('it wrote no out/result.json', 'output');
  const pages: Written['pages'] = {};
  const pictures: Written['pictures'] = {};
  if (hasPages) {
    for (const file of namesIn(join(work, 'out/pages'))) {
      const name = PAGE.exec(file)?.[1];
      const page = name === undefined ? null : readPlain(work, 'out/pages', file, MAX_VIEW_BYTES);
      if (name === undefined || page === null)
        throw new StepFailed('out/pages/ holds only <name>.json, the pages of this system', 'bad_page');
      pages[name] = page.toString('utf8');
    }
    const drawn = namesIn(join(work, 'out')).filter((x) => PICTURE.test(x));
    if (drawn.length > MOST_PICTURES)
      throw new StepFailed(`it drew more than ${MOST_PICTURES} pictures`, 'bad_picture');
    for (const file of drawn) {
      const bytes = readPlain(work, 'out', file, PICTURE_BYTES);
      if (bytes !== null) pictures[file] = bytes;
    }
  }
  return { raw: raw.toString('utf8'), pages, pictures };
}
const shaOf = ({ raw, pages, pictures }: Written): string =>
  sha256Hex(
    JSON.stringify([raw, pages, Object.entries(pictures).map(([name, bytes]) => [name, sha256Hex(bytes)])]),
  );
