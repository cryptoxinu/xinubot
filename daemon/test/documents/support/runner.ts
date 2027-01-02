import { spawn } from 'node:child_process';
import { createWriteStream, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Job, JobResult, SandboxRunner, ServerChild } from '../../../src/tools/shell/runner.ts';

/** What Node has compiled from our code already. Without it each child compiles all of it again. */
const { NODE_COMPILE_CACHE } = process.env;
const COMPILED = NODE_COMPILE_CACHE === undefined ? {} : { NODE_COMPILE_CACHE };

/**
 * Runs the command of a job as a plain child, for the machines that have no sandbox. It keeps to the time and says what
 * came out; what holds a job in is proved on a Mac, with the real sandbox.
 */
export class PlainRunner implements SandboxRunner {
  readonly jobs: Job[] = [];
  isOpen = true;
  /** Runs when a job is over and before anybody hears of it. */
  after: () => Promise<void> = () => Promise.resolve();

  available(): Promise<boolean> {
    return Promise.resolve(this.isOpen);
  }
  isAlive(): boolean {
    return false;
  }
  leave(): void {
    throw new Error('nothing is ever left of a plain child');
  }
  serve(job: Job): Promise<ServerChild> {
    return Promise.reject(new Error(`no program stays here: ${job.commandFile}`));
  }
  async run(job: Job, signal: AbortSignal): Promise<JobResult> {
    const result = await this.#run(job, signal);
    await this.after();
    return result;
  }
  #run(job: Job, signal: AbortSignal): Promise<JobResult> {
    this.jobs.push(job);
    const output = join(job.folder, 'output');
    symlinkSync(process.execPath, join(job.folder, 'node'));
    const env = { ...job.env, ...COMPILED, PATH: `${job.env['PATH'] ?? ''}:${job.folder}` };
    const child = spawn('/bin/bash', ['--noprofile', '--norc', job.commandFile], {
      ...{ cwd: job.cwd, env },
      ...{ stdio: ['ignore', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL' },
    });
    const file = createWriteStream(output);
    child.stdout?.pipe(file);
    child.on('error', () => undefined);
    return new Promise((resolve) => {
      const used = { memoryBytes: 0, cpuMs: 0 };
      child.on('close', (code) => {
        const end = (): void =>
          resolve({
            ...{ output, durationMs: 0, used },
            ...(signal.aborted
              ? { status: 'cancelled' }
              : { status: 'exited', ...(code === null ? {} : { exitCode: code }) }),
          });
        if (file.writableFinished) end();
        else file.on('finish', end);
      });
    });
  }
}
