/**
 * Puts the pinned program up in the sandbox of this Mac. It gets a folder that lives as long as it does, the folder of
 * its own sign-in, and a way out to the two hosts of the vendor; it cannot read the data of the daemon, the home of the
 * Mac's user or the sign-in of another account. Like every job in the sandbox it may start the common programs of the
 * system and what lies in the folders of this one start, and all of that is held by the same rules. Nothing is started
 * from the folder of the sign-in, which is there for the next start too.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { JOB_LIMITS, type SandboxRunner } from '../../tools/shell/runner.ts';
import type { EgressProxy } from '../../web/egress/proxy.ts';
import type { Ready } from '../claude-plan/install.ts';
import { type StartProgram, notStarted } from './program.ts';
import { HOSTS, argumentsOf, environmentOf, settingsFile } from './settings.ts';

/** It holds the talk in its memory, and its own program file is large. */
const MEMORY_BYTES = 3 * 1024 ** 3;
const PROCESSES = 8;
const SETTINGS = 'config.toml';
/**
 * The plain files that stay in the folder of a sign-in from one start to the next. The second is a number that the
 * program has thrown for itself: with a new one at each start every talk would look to the vendor like another machine.
 */
const STAY: readonly string[] = ['auth.json', 'installation_id', SETTINGS];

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
  return async ({ account, check, signal, isFarewell = false }) => {
    const ready = await p.installed();
    if (!ready.ready) throw notStarted(ready.reason);
    await p.sandboxReady();
    const sandbox = p.sandbox();
    if (sandbox === null || !(await sandbox.available()))
      throw new XinuError(
        'sandbox_unavailable',
        'there is no sandbox on this Mac to run the program of the plan in',
      );
    const made = await folderAt(join(p.jobs, randomBytes(9).toString('hex')));
    let credential: string | null = null;
    let handedOff = false;
    const clear = async (): Promise<void> => {
      if (credential !== null) p.proxy().revoke(credential);
      credential = null;
      // While something of it may live, its folder is the note by which it is found, and the sandbox sees to the rest.
      // leave removes the job from the sandbox's tracking set. Its absence then proves nothing on retry.
      if (!handedOff && sandbox.isAlive(made)) {
        handedOff = true;
        sandbox.leave(made);
      }
      if (handedOff) {
        // The keeper takes over at shutdown. This start cannot certify that the login is idle.
        throw new XinuError('provider_error', 'the program of the plan could not be stopped');
      }
      await rm(made, { recursive: true, force: true });
    };
    try {
      const login = await loginAt(p.loginDir(account), made, isFarewell);
      const [home, cwd, state] = [join(made, 'home'), join(made, 'work'), join(made, 'state')];
      for (const dir of [home, cwd, state]) await mkdir(dir, { mode: 0o700 });
      // Put in its place whole: another start may read it at this moment.
      const settings = join(made, SETTINGS);
      writeFileSync(settings, settingsFile(), { mode: 0o600, flag: 'wx' });
      await rename(settings, join(login, SETTINGS));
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
          env: environmentOf({ home, login, isFarewell }),
          ports: check === null ? [] : [check.port],
          // As it starts it asks for what an administrator of the Mac has set for it, and ends when nobody answers.
          asksPreferences: true,
          limits: { ...JOB_LIMITS, memoryBytes: MEMORY_BYTES, processes: PROCESSES, timeoutMs: Infinity },
          reach: {
            ...{
              readFiles: [],
              readRoots: [dirname(dirname(program))],
              writeRoots: [home, cwd, state, login],
            },
            ...{ startRoots: [dirname(program)], noStart: [], noStartRoots: [login], noRead: [] },
            fixedNames: [login, join(login, 'auth.leaving')],
            owner: { layers: [], data: await realpath(p.data) },
          },
        },
        signal,
      );
      let ending: Promise<void> | null = null;
      const end = (): Promise<void> =>
        (ending ??= child
          .kill()
          .then(clear)
          .catch((e: unknown) => {
            ending = null;
            throw e;
          }));
      // One that went by itself leaves nothing behind either.
      child.exited.then(end, end).catch((e: unknown) => p.log.error('codex_plan.clear', e));
      return { child, cwd, end };
    } catch (e) {
      await clear().catch((x: unknown) => p.log.error('codex_plan.clear', x));
      throw e;
    }
  };
}

/**
 * The folder of a sign-in, in which the program may write, so nothing in it is taken on trust. It is a real one in its
 * real place, or it is made anew and nobody is signed in; and what a start before has left there beside the sign-in goes.
 */
async function loginAt(path: string, made: string, isFarewell: boolean): Promise<string> {
  const login = join(await folderAt(dirname(path)), basename(path));
  const there = lstatSync(login, { throwIfNoEntry: false });
  if (there !== undefined && !there.isDirectory()) await unlink(login);
  await mkdir(login, { recursive: true, mode: 0o700 });
  if (!lstatSync(login).isDirectory()) throw notStarted('the sign-in folder is unavailable');
  // Move each extra as a unit into the private job folder. No walk through a tree another start can change.
  let next = 0;
  for (const e of await readdir(login, { withFileTypes: true })) {
    if (e.isFile() && (STAY.includes(e.name) || (isFarewell && e.name === 'auth.leaving'))) continue;
    try {
      await rename(join(login, e.name), join(made, `extra-${next++}`));
    } catch (e) {
      // Another start can have put it aside first.
      if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) throw e;
    }
  }
  return login;
}
/** The rules of the sandbox know a file by its real path alone. */
export async function folderAt(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  return realpath(path);
}
export const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;
