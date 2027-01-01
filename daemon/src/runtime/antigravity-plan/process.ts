/**
 * Puts Google's pinned program up in the sandbox of this Mac. It gets a home and a work folder that live as long as it
 * does, one port of ours and a way out to the vendor's hosts. It cannot read the data of the daemon, the home of the
 * Mac's user, the keychain or the sign-in of another account.
 *
 * What it keeps of a talk lies in the same folder as what it keeps of the sign-in. So only the program that signs in or
 * out works in the folder of the sign-in itself. Every other start has a home of its own, in which the files of the
 * sign-in have a second name: the talk goes with that home, and the sign-in stays. Nothing here reads one of these files.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { link, lstat, mkdir, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { JOB_LIMITS } from '../../tools/shell/runner.ts';
import { type ProcessParts, folderAt, quoted } from '../codex-plan/process.ts';
import { notStarted } from '../codex-plan/program.ts';
import type { Door, StartProgram } from './session.ts';
import {
  AGENT,
  HOSTS,
  agentFile,
  argumentsOf,
  environmentOf,
  hookFile,
  serverFile,
  settingsFile,
} from './settings.ts';

/** With one talk it took 279 MB (`docs/plan/spike-results/E2.md`). */
const MEMORY_BYTES = 2 * 1024 ** 3;
const PROCESSES = 8;
/** The folder in which the program keeps everything, and the one of what it is told. Both lie in its home. */
const OWN = join('.gemini', 'antigravity-cli');
const CONFIG = join('.gemini', 'config');
/**
 * What it makes with nobody signed in (seen 2026-12-28). None of it is the sign-in, and some of it holds words of a talk
 * or their titles, so none of it goes from one start to the next.
 */
const GENERATED: ReadonlySet<string> = new Set([
  CONFIG,
  ...[
    ...['brain', 'builtin', 'cli.log', 'conversation_summaries.db', 'conversations', 'crashes', 'implicit'],
    ...['jetski_state.pbtxt', 'log', 'mcp', 'media_cas', 'presence', 'settings.json'],
    ...[join('cache', 'conversation_metadata.json'), join('cache', 'last_conversations.json')],
  ].map((name) => join(OWN, name)),
]);
/** A sign-in is a few files. More than this is something else. */
const [MOST_FILES, MOST_DEPTH] = [200, 6];

// Empty until the owner-present check of the pinned program. Never infer a login file from its contents.
const LOGIN_FILES: readonly string[] = [];
export function sandboxed(p: ProcessParts & { loginFiles?: readonly string[] }): StartProgram {
  return async ({ account, purpose, door, signal }) => {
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
      if (!handedOff && sandbox.isAlive(made)) {
        handedOff = true;
        sandbox.leave(made);
      }
      if (handedOff) throw new XinuError('provider_error', 'the program of the plan could not be stopped');
      await rm(made, { recursive: true, force: true });
    };
    try {
      const login = await loginAt(p.loginDir(account));
      const isItsOwn = purpose.kind === 'sign_in' || purpose.kind === 'sign_out';
      const [home, work] = [isItsOwn ? login : join(made, 'home'), join(made, 'work')];
      await mkdir(work, { mode: 0o700 });
      const renew = isItsOwn ? null : await secondNames(login, home, p.loginFiles ?? LOGIN_FILES);
      await tell(home, door);
      const program = await realpath(p.programIn(ready.dir));
      const commandFile = join(made, 'command');
      const words = [program, ...argumentsOf(purpose)].map(quoted).join(' ');
      writeFileSync(commandFile, `exec ${words}\n`, { flag: 'wx' });
      chmodSync(commandFile, 0o400);
      const proxy = await p.proxy().issue({ client: 'runtime', allowedHosts: [...HOSTS] });
      credential = proxy.id;
      const child = await sandbox.serve(
        {
          ...{ folder: made, commandFile, cwd: work, proxy },
          env: environmentOf({ home, work }),
          ports: door === null ? [] : [door.port],
          // Its parts speak with each other over ports of this machine, and it ends when it can open none.
          listens: true,
          limits: { ...JOB_LIMITS, memoryBytes: MEMORY_BYTES, processes: PROCESSES, timeoutMs: Infinity },
          reach: {
            // Every program of a Mac may read it. This one looks its own machine up in there.
            readFiles: ['/private/etc/hosts'],
            readRoots: [dirname(program)],
            writeRoots: [home, work],
            startRoots: [dirname(program)],
            ...{ noStart: [], noStartRoots: [home, work], noRead: [], fixedNames: [home] },
            owner: { layers: [], data: await realpath(p.data) },
          },
        },
        signal,
      );
      let ending: Promise<void> | null = null;
      const end = (): Promise<void> =>
        (ending ??= child
          .kill()
          .then(async () => {
            try {
              if (!sandbox.isAlive(made)) await renew?.();
            } finally {
              await clear();
            }
          })
          .catch((e: unknown) => {
            ending = null;
            throw e;
          }));
      // One that went by itself leaves nothing behind either.
      child.exited.then(end, end).catch((e: unknown) => p.log.error('antigravity_plan.clear', e));
      return { child, folder: join(home, OWN), end };
    } catch (e) {
      await clear().catch((x: unknown) => p.log.error('antigravity_plan.clear', x));
      throw e;
    }
  };
}

/** The folder of a sign-in: a real one in its real place, or it is made anew and nobody is signed in. */
async function loginAt(path: string): Promise<string> {
  const login = join(await folderAt(dirname(path)), basename(path));
  if ((await kindOf(login)) === 'other') await unlink(login);
  await mkdir(login, { recursive: true, mode: 0o700 });
  if ((await kindOf(login)) !== 'folder') throw notStarted('the sign-in folder is unavailable');
  return login;
}

/** Whatever the program is told, each time anew. A folder that is none could lead it, and us, to another place. */
async function tell(home: string, door: Door | null): Promise<void> {
  for (const dir of [dirname(OWN), OWN]) {
    await mkdir(join(home, dir), { mode: 0o700 }).catch(unlessThere);
    if ((await kindOf(join(home, dir))) !== 'folder') throw notStarted('the sign-in folder is not whole');
  }
  const settings = join(home, OWN, 'settings.json');
  for (const old of [settings, join(home, CONFIG)]) await rm(old, { recursive: true, force: true });
  await mkdir(join(home, CONFIG, 'agents'), { recursive: true, mode: 0o700 });
  put(settings, settingsFile());
  put(join(home, CONFIG, 'hooks.json'), hookFile());
  if (door === null) return;
  put(join(home, CONFIG, 'mcp_config.json'), serverFile(door));
  put(join(home, CONFIG, 'agents', `${AGENT}.md`), agentFile());
}
const put = (path: string, what: JsonObject | string): void =>
  writeFileSync(path, typeof what === 'string' ? what : JSON.stringify(what), { mode: 0o600, flag: 'wx' });

/**
 * Only the verified names cross over. A replacement written by rename follows the session back only while the
 * original is still the one we linked. Changes made in place already stand at both names.
 */
async function secondNames(
  login: string,
  home: string,
  allowed: readonly string[],
): Promise<() => Promise<void>> {
  const unknown = () => notStarted('The Google sign-in files need to be checked on your Mac first.');
  const linked: { name: string; ino: number }[] = [];
  let left = MOST_FILES;
  const go = async (at: string, depth: number): Promise<void> => {
    for (const entry of await readdir(join(login, at), { withFileTypes: true })) {
      const name = join(at, entry.name);
      if (GENERATED.has(name)) continue;
      if (--left < 0) throw unknown();
      if (entry.isDirectory() && depth < MOST_DEPTH) await go(name, depth + 1);
      else if (entry.isFile() && allowed.includes(name)) {
        const target = join(home, name);
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await link(join(login, name), target);
        const file = await lstat(target);
        if (!file.isFile()) throw unknown();
        linked.push({ name, ino: file.ino });
      } else throw unknown();
    }
  };
  await mkdir(home, { mode: 0o700 });
  await go('', 0);
  return async () => {
    for (const { name, ino } of linked) {
      const [from, to] = [join(home, name), join(login, name)];
      if ((await realpath(dirname(from))) !== dirname(from) || (await realpath(dirname(to))) !== dirname(to))
        throw unknown();
      const file = await lstat(from);
      if (!file.isFile()) throw unknown();
      if (file.ino === ino) continue;
      if (file.nlink !== 1 || (await lstat(to)).ino !== ino) throw unknown();
      await rename(from, to);
    }
  };
}

async function kindOf(path: string): Promise<'folder' | 'other' | null> {
  try {
    return (await lstat(path)).isDirectory() ? 'folder' : 'other';
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return null;
    throw e;
  }
}
function unlessThere(e: unknown): void {
  if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e;
}
