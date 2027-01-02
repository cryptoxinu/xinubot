import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { jobEnvironment } from '../tools/shell/developer.ts';
import { JOB_LIMITS, type JobResult, type SandboxRunner } from '../tools/shell/runner.ts';
import type { Script } from './automation.ts';
import type { GateInput, GateOutput, JobOutput } from './registries.ts';

const SECONDS = 30;
const OUTPUT_BYTES = 64 * 1024;
/** Of a check of ours, which may keep a place for each of some thousand conversations. */
export const OWN_STATE_BYTES = 1024 * 1024;
const CONTEXT_CHARS = 8000;
const MEMORY_BYTES = 256 * 1024 ** 2;
/** A script works beside everything else that the Mac does (rule 59). */
const TWO_THREADS = Object.fromEntries(
  ['OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS', 'UV_THREADPOOL_SIZE'].map((n) => [
    n,
    '2',
  ]),
);

export interface ReadPage {
  url: string;
  text: string;
}
export interface Ran {
  /** What it wrote, up to the limit. */
  output: string;
  exitCode: number | null;
  durationMs: number;
}
export interface ScriptJob {
  /** Names its folder, so it is unique. */
  id: string;
  script: Script;
  input: GateInput;
  /** What `get` answers, and what it says for any other address. */
  pages: readonly ReadPage[];
  otherwise: 'not declared' | 'not recorded';
}
/** Runs a script in the sandbox. It has no network and no file of anybody (rules 7 and 15). */
export interface Scripts {
  run(j: ScriptJob, signal: AbortSignal): Promise<Ran>;
}

/** `get <address>`: a page that the daemon has read before the start. */
const getCommand = (otherwise: string): string => `#!/bin/bash
here="\${0%/*}/../pages"
n=0
while IFS= read -r line; do
  n=$((n + 1))
  if [ "$line" = "$1" ]; then exec cat "$here/$n"; fi
done < "$here/index"
echo "${otherwise}: $1" >&2
exit 3
`;
const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;

interface ScriptParts {
  /** Once the sandbox has shown whether it holds, which at a start takes a moment. */
  sandbox: () => Promise<SandboxRunner | null>;
  folder: string;
  developer: string | null;
}
export class SandboxedScripts implements Scripts {
  readonly #o: ScriptParts;

  /** `folder`: below the workspaces, where a start looks for what a crash left at work. */
  constructor(o: ScriptParts) {
    this.#o = o;
  }

  async run({ id, script, input, pages, otherwise }: ScriptJob, signal: AbortSignal): Promise<Ran> {
    const sandbox = await this.#o.sandbox();
    if (sandbox === null || !(await sandbox.available()))
      throw new XinuError(
        'sandbox_unavailable',
        'scripts are switched off, because the sandbox does not hold here',
      );
    mkdirSync(this.#o.folder, { recursive: true, mode: 0o700 });
    // The sandbox knows a folder by its real name only, and the data folder can lie behind a link.
    const folder = join(realpathSync.native(this.#o.folder), 'jobs', id);
    const work = join(folder, 'work');
    try {
      for (const d of ['bin', 'pages', 'tmp']) mkdirSync(join(work, d), { recursive: true, mode: 0o700 });
      writeFileSync(join(work, 'bin/get'), getCommand(otherwise), { mode: 0o700 });
      writeFileSync(join(work, 'pages/index'), pages.map((p) => `${p.url}\n`).join(''));
      for (const [i, p] of pages.entries()) writeFileSync(join(work, 'pages', String(i + 1)), p.text);
      const file = join(work, script.language === 'sh' ? 'script.sh' : 'script.mjs');
      writeFileSync(file, script.source, { mode: 0o600 });
      writeFileSync(join(work, 'input.json'), JSON.stringify(input));
      const commandFile = join(folder, 'command');
      const program = script.language === 'sh' ? '/bin/bash --noprofile --norc' : 'node';
      writeFileSync(
        commandFile,
        `exec ${program} ${quoted(file)} < ${quoted(join(work, 'input.json'))} 2>/dev/null\n`,
        { mode: 0o600 },
      );
      const env = jobEnvironment(join(work, 'tmp'), this.#o.developer);
      const result: JobResult = await sandbox.run(
        {
          ...{ folder, commandFile, cwd: join(work, 'tmp'), background: true },
          reach: { readFiles: [], readRoots: [], writeRoots: [work], noStart: [], noRead: [] },
          env: { ...env, ...TWO_THREADS, PATH: `${join(work, 'bin')}:${env['PATH'] ?? ''}` },
          limits: {
            ...JOB_LIMITS,
            ...{ timeoutMs: (script.timeoutSeconds ?? SECONDS) * 1000, outputBytes: OUTPUT_BYTES },
            ...{ memoryBytes: MEMORY_BYTES, writtenBytes: MEMORY_BYTES },
          },
        },
        signal,
      );
      if (result.status === 'cancelled')
        throw new XinuError('timeout', 'it was stopped', { reason: 'cancelled' });
      if (result.status === 'timed_out') throw failed('it took too long', 'timeout');
      if (result.limit !== undefined) throw failed(`it went over its limit of ${result.limit}`, result.limit);
      return {
        output: readFileSync(result.output, 'utf8'),
        ...{ exitCode: result.exitCode ?? null, durationMs: result.durationMs },
      };
    } finally {
      if (sandbox.isAlive(folder)) sandbox.leave(folder);
      else rmSync(folder, { recursive: true, force: true });
    }
  }
}

const failed = (what: string, reason: string): XinuError => new XinuError('tool_failed', what, { reason });
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The one object of JSON that it wrote. Anything beside it is a failure (rule 18). */
function objectIn(r: Ran, known: readonly string[]): JsonObject {
  if (r.exitCode !== 0) throw failed(`it ended with ${r.exitCode ?? 'no'} exit code`, 'exit');
  let v: unknown;
  try {
    v = JSON.parse(r.output);
  } catch {
    throw failed('it did not write exactly one object of JSON', 'output');
  }
  if (!isObject(v)) throw failed('it did not write an object of JSON', 'output');
  const strange = Object.keys(v).find((k) => !known.includes(k));
  if (strange !== undefined) throw failed(`"${strange}" is no part of its answer`, 'output');
  return v;
}
const optionalText = (v: unknown, name: string): Record<string, string> => {
  if (v === undefined) return {};
  if (typeof v !== 'string' || v.length > CONTEXT_CHARS)
    throw failed(`"${name}" is a text of at most ${CONTEXT_CHARS} characters`, 'output');
  return { [name]: v };
};
export function checkState(state: Json | undefined, most = OUTPUT_BYTES): { state?: Json } {
  if (state === undefined) return {};
  if (JSON.stringify(state).length > most)
    throw failed(`its state is larger than ${most / 1024} KB`, 'output');
  return { state };
}

export function gateOutput(r: Ran): GateOutput {
  const v = objectIn(r, ['wake', 'context', 'state']);
  if (typeof v['wake'] !== 'boolean') throw failed('"wake" is true or false', 'output');
  return { wake: v['wake'], ...optionalText(v['context'], 'context'), ...checkState(v['state']) };
}
export function scriptOutput(r: Ran): JobOutput {
  const v = objectIn(r, ['result', 'text', 'state']);
  const { result } = v;
  if (result !== 'nothing' && result !== 'report')
    throw failed('"result" is "nothing" or "report"', 'output');
  const text = optionalText(v['text'], 'text');
  if (result === 'report' && (text['text'] ?? '').trim() === '')
    throw failed('a report has a text', 'output');
  return { result, ...text, ...checkState(v['state']) };
}
