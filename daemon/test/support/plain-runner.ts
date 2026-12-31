import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type SandboxRunner, atWorkIn } from '../../src/tools/shell/runner.ts';
import type { DaemonModule, Host } from '../../src/host.ts';

/**
 * Runs a job as it is, with nothing around it. For scripts that a test wrote itself, on a computer that has no sandbox of
 * ours, so that what comes after a script can be tested there too. It says nothing about the sandbox. Its jobs are known as
 * those of the real one are: on a Mac the look for what others left would else take the folder of one that is at work.
 */
export const plainRunner: SandboxRunner = {
  available: () => Promise.resolve(true),
  run: (job, signal) => atWorkIn(job.folder, () => runPlain(job, signal)),
  serve: () => Promise.reject(new Error('no program that stays is started here')),
  isAlive: () => false,
  leave: () => undefined,
};
async function runPlain(
  ...[job, signal]: Parameters<SandboxRunner['run']>
): ReturnType<SandboxRunner['run']> {
  const began = performance.now();
  const output = join(job.folder, 'output');
  await job.beforeStart?.();
  if (signal.aborted || job.stopping?.aborted === true)
    return { status: 'cancelled', output, durationMs: 0, used: { memoryBytes: 0, cpuMs: 0 } };
  const file = openSync(output, 'w');
  try {
    const env = { ...job.env, PATH: `${job.env['PATH'] ?? ''}:${dirname(process.execPath)}` };
    await job.beforeStart?.();
    const child = spawn('/bin/bash', ['--noprofile', '--norc', job.commandFile], {
      ...{
        cwd: job.cwd,
        env,
        signal,
        timeout: job.limits.timeoutMs,
        stdio: [job.input === undefined ? 'ignore' : 'pipe', file, 'ignore'],
      },
    });
    child.once('spawn', () => job.onStart?.());
    child.stdin?.on('error', () => undefined);
    child.once('spawn', () => {
      job.onStart?.();
      child.stdin?.end(job.input);
    });
    const [exitCode] = (await once(child, 'close')) as [number | null];
    const durationMs = performance.now() - began;
    return {
      status: 'exited',
      ...(exitCode === null ? {} : { exitCode }),
      output,
      durationMs,
      used: { memoryBytes: 0, cpuMs: 0 },
    };
  } finally {
    closeSync(file);
  }
}

/**
 * A module of a whole daemon that runs its jobs in `plain`. On a Mac the shell clears away, as it begins, the folder of
 * every job that the real sandbox does not have in hand, and it knows nothing of this one. So no job begins before that.
 */
export function onPlain(
  make: (sandbox: SandboxRunner) => DaemonModule,
  plain: SandboxRunner = plainRunner,
): DaemonModule {
  let host: Host | null = null;
  const module = make({
    async available() {
      await host?.need('core-shell');
      return plain.available();
    },
    run: (job, signal) => plain.run(job, signal),
    serve: (job, signal) => plain.serve(job, signal),
    isAlive: (folder) => plain.isAlive(folder),
    leave: (folder) => plain.leave(folder),
  });
  return {
    ...module,
    wire(h) {
      host = h;
      return module.wire(h);
    },
  };
}
