import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProposedProgram } from '@xinu/proto';
import type { idMaker } from '../ids.ts';
import { XinuError } from '../errors.ts';
import { jobEnvironment } from '../tools/shell/developer.ts';
import { JOB_LIMITS, type SandboxRunner } from '../tools/shell/runner.ts';
import type { SkillFiles } from './types.ts';

const TIMEOUT_MS = 30_000;
const OUTPUT_BYTES = 64 * 1024;
const MOST_BYTES = 256 * 1024 ** 2;
/** Of what it wrote, for the card. */
const SHOWN = 1500;

/**
 * Tries a script of a proposed skill once, on the example that came with it, before anybody has allowed it. It works in
 * the sandbox without a network, on copies in a folder of its own, and nothing of it is kept but what it wrote.
 */
export interface Trials {
  run(files: SkillFiles, path: string, input: string, signal: AbortSignal): Promise<ProposedProgram>;
}

const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
/** What runs it, by its first line or its name. */
function programFor(path: string, data: Uint8Array | undefined, developer: string | null): string | null {
  const [first = ''] = new TextDecoder().decode(data ?? new Uint8Array()).split('\n', 1);
  const by = first.startsWith('#!') ? (/([\w.]+)\s*(?:-\S+\s*)*$/.exec(first)?.[1] ?? '') : '';
  const is = (names: RegExp, ends: RegExp): boolean => (by === '' ? ends.test(path) : names.test(by));
  if (is(/^(?:ba|z|da)?sh$/, /\.(?:ba|z)?sh$/)) return '/bin/bash --noprofile --norc';
  if (is(/^node$/, /\.[cm]?js$/)) return 'node';
  if (is(/^python[\d.]*$/, /\.py$/)) return developer === null ? null : 'python3';
  return is(/^perl$/, /\.pl$/) ? 'perl' : null;
}

interface TrialParts {
  /** Once it has shown whether it holds. */
  sandbox: () => Promise<SandboxRunner | null>;
  /** Below the workspaces, where a start looks for what a crash left at work. */
  folder: string;
  developer: string | null;
  newId: ReturnType<typeof idMaker>;
}
export class SandboxTrials implements Trials {
  readonly #o: TrialParts;

  constructor(o: TrialParts) {
    this.#o = o;
  }

  async run(files: SkillFiles, path: string, input: string, signal: AbortSignal): Promise<ProposedProgram> {
    const { developer } = this.#o;
    const program = programFor(path, files.get(path), developer);
    if (program === null) return { path, trial: 'not_runnable' };
    const sandbox = await this.#o.sandbox();
    if (sandbox === null || !(await sandbox.available())) return { path, trial: 'no_sandbox' };
    mkdirSync(this.#o.folder, { recursive: true, mode: 0o700 });
    // The sandbox knows a folder by its real name only.
    const folder = join(realpathSync.native(this.#o.folder), 'jobs', this.#o.newId('stp'));
    const work = join(folder, 'work');
    try {
      const [skill, tmp] = [join(work, 'skill'), join(work, 'tmp')];
      mkdirSync(tmp, { recursive: true, mode: 0o700 });
      for (const [name, data] of files) {
        mkdirSync(dirname(join(skill, name)), { recursive: true, mode: 0o700 });
        writeFileSync(join(skill, name), data, { mode: 0o600 });
      }
      writeFileSync(join(work, 'input'), input);
      const commandFile = join(folder, 'command');
      const command = `exec ${program} ${quoted(join(skill, path))} < ${quoted(join(work, 'input'))} 2>&1\n`;
      writeFileSync(commandFile, command, { mode: 0o600 });
      const result = await sandbox.run(
        {
          ...{ folder, commandFile, cwd: tmp, env: jobEnvironment(tmp, developer) },
          reach: { readFiles: [], readRoots: [], writeRoots: [work], noStart: [], noRead: [] },
          limits: {
            ...JOB_LIMITS,
            ...{ timeoutMs: TIMEOUT_MS, outputBytes: OUTPUT_BYTES },
            ...{ memoryBytes: MOST_BYTES, writtenBytes: MOST_BYTES },
          },
        },
        signal,
      );
      if (result.status === 'cancelled') throw new XinuError('timeout', 'the trial was stopped');
      const said = shown(readFileSync(result.output, 'utf8'));
      const wrote = said === '' ? {} : { wrote: said };
      if (result.status !== 'exited' || result.limit !== undefined)
        return { path, trial: 'stopped', ...wrote };
      return {
        ...{ path, trial: 'ended', ...wrote },
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      };
    } catch (e) {
      if (e instanceof XinuError && e.code === 'sandbox_unavailable') return { path, trial: 'no_sandbox' };
      throw e;
    } finally {
      if (sandbox.isAlive(folder)) sandbox.leave(folder);
      else rmSync(folder, { recursive: true, force: true });
    }
  }
}

/** Nothing in it moves the cursor or turns the order of the letters round. */
const shown = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{C}\n\t]/gu, '')
    .trim()
    .slice(0, SHOWN)
    .toWellFormed();
