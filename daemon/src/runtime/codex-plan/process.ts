/**
 * Puts the pinned program up in the sandbox of this Mac. It gets a folder that lives as long as it does, the folder of
 * its own sign-in, and a way out to the two hosts of the vendor; it cannot read the data of the daemon, the home of the
 * Mac's user or the sign-in of another account, and it can start no program but itself.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { JOB_LIMITS, type SandboxRunner } from '../../tools/shell/runner.ts';
import type { EgressProxy } from '../../web/egress/proxy.ts';
import type { Ready } from '../claude-plan/install.ts';
import type { StartProgram } from './program.ts';
import { HOSTS, argumentsOf, environmentOf, settingsFile } from './settings.ts';

/** It holds the talk in its memory, and its own program file is large. */
const MEMORY_BYTES = 3 * 1024 ** 3;
const PROCESSES = 8;

export interface ProcessParts {
  log: Logger;
  sandbox: () => SandboxRunner | null;
  /** Until the part of the program that brings the sandbox works or is off. */
  sandboxReady: () => Promise<unknown>;
  proxy: () => EgressProxy;
  /** The cheap look at the installed files, before each start. */
  installed: () => Promise<Ready>;
  /** The program in an installed folder. */
  programIn: (dir: string) => string;
  /** `workspaces/.plans/jobs`, where what a crash leaves behind is cleared up like that of every job. */
  jobs: string;
  /** The folder of the sign-in of an account, 0700. */
  loginDir: (account: string) => string;
  /** The data folder, which is closed to it but for its own two folders. */
  data: string;
}

export function sandboxed(p: ProcessParts): StartProgram {
  return async ({ account, check, signal }) => {
    const ready = await p.installed();
    if (!ready.ready) throw new XinuError('unsupported', ready.reason);
    await p.sandboxReady();
    const sandbox = p.sandbox();
    if (sandbox === null || !(await sandbox.available()))
      throw new XinuError(
        'sandbox_unavailable',
        'there is no sandbox on this Mac to run the program of the plan in',
      );
    // The rules of the sandbox know a file by its real path alone.
    const login = await folderAt(p.loginDir(account));
    const made = await folderAt(join(p.jobs, randomBytes(9).toString('hex')));
    let credential: string | null = null;
    const clear = async (): Promise<void> => {
      if (credential !== null) p.proxy().revoke(credential);
      credential = null;
      // While something of it may live, its folder is the note by which it is found, and the sandbox sees to the rest.
      if (sandbox.isAlive(made)) sandbox.leave(made);
      else await rm(made, { recursive: true, force: true });
    };
    try {
      const [home, cwd, state] = [join(made, 'home'), join(made, 'work'), join(made, 'state')];
      for (const dir of [home, cwd, state]) await mkdir(dir, { mode: 0o700 });
      writeFileSync(join(login, 'config.toml'), settingsFile(), { mode: 0o600 });
      const program = await realpath(p.programIn(ready.dir));
      const args = argumentsOf({ state, check: check?.url ?? null });
      const commandFile = join(made, 'command');
      writeFileSync(commandFile, `exec ${[program, ...args].map(quoted).join(' ')}\n`, { flag: 'wx' });
      chmodSync(commandFile, 0o400);
      const proxy = await p.proxy().issue({ client: 'runtime', allowedHosts: [...HOSTS] });
      credential = proxy.id;
      const child = await sandbox.serve(
        {
          ...{ folder: made, commandFile, cwd, proxy },
          env: environmentOf({ home, login }),
          ports: check === null ? [] : [check.port],
          limits: { ...JOB_LIMITS, memoryBytes: MEMORY_BYTES, processes: PROCESSES, timeoutMs: Infinity },
          reach: {
            ...{
              readFiles: [],
              readRoots: [dirname(dirname(program))],
              writeRoots: [home, cwd, state, login],
            },
            ...{ startRoots: [dirname(program)], noStart: [], noRead: [] },
            owner: { layers: [], data: await realpath(p.data) },
          },
        },
        signal,
      );
      let ending: Promise<void> | null = null;
      const end = (): Promise<void> => (ending ??= child.kill().then(clear));
      // One that went by itself leaves nothing behind either.
      child.exited.then(end, end).catch((e: unknown) => p.log.error('codex_plan.clear', e));
      return { child, cwd, end };
    } catch (e) {
      await clear().catch((x: unknown) => p.log.error('codex_plan.clear', x));
      throw e;
    }
  };
}

async function folderAt(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  return realpath(path);
}
const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;
