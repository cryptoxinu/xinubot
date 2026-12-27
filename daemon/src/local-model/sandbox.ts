import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { STARTS_ALONE } from '../tools/shell/profile.ts';

/** What the build names: the program, and the file of the model with its digest. */
export interface ModelFiles {
  program: string;
  file: string;
  sha256: string;
}

const text = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;

/** Computing on the graphics part of the Mac. */
const GRAPHICS = [
  '(allow iokit-open (iokit-user-client-class "AGXDeviceUserClient") (iokit-user-client-class "IOSurfaceRootUserClient"))',
  '(allow iokit-get-properties)',
  // It belongs to Metal, which makes the programs for that part in it.
  '(allow mach-lookup (xpc-service-name "com.apple.MTLCompilerService"))',
];

/**
 * What the program may do: read itself, the system's libraries and the model, and open its own socket. The rest is
 * refused, every address of a network and every service of the Mac above all. Only with `graphics` it reaches the
 * graphics part.
 */
export function profileFor(p: { program: string; file: string; socket: string; graphics?: boolean }): string {
  return [
    '(version 1)',
    '(deny default)',
    ...STARTS_ALONE,
    `(allow process-exec* (literal ${text(p.program)}))`,
    `(allow file-read* (subpath ${text(dirname(p.program))}) (literal ${text(p.file)}))`,
    `(allow file-read-metadata ${[p.program, p.file, p.socket].map((path) => `(path-ancestors ${text(path)})`).join(' ')})`,
    `(allow file-read* file-write* (literal ${text(p.socket)}))`,
    ...(p.graphics === true ? GRAPHICS : []),
    '(deny network*)',
    `(allow network-bind network-inbound (local unix-socket (path-literal ${text(p.socket)})))`,
  ].join('\n');
}

/** Of every model: nothing is fetched, served as a page or written down. */
const ALWAYS = ['--offline', '--no-webui', '--log-disable'];

/** The program in its sandbox, with an empty environment. */
export function sandboxed(
  p: ModelFiles,
  socket: string,
  flags: readonly string[],
  graphics = false,
): ChildProcess {
  const [program, file] = [realpathSync(p.program), realpathSync(p.file)];
  // The folder of the socket by its real name, which is the one that the system compares.
  const real = `${realpathSync(dirname(socket))}/${basename(socket)}`;
  const profile = profileFor({ program, file, socket: real, graphics });
  return tied('/usr/bin/sandbox-exec', [
    ...['-p', profile, program, '-m', file, '--host', real],
    ...flags,
    ...ALWAYS,
  ]);
}

/** The pipe gets a number of its own first: some shells give what runs behind an empty input in place of theirs. */
const TIE = 'exec 3<&0; { read -r _ <&3; kill -9 $$; } & exec "$@" </dev/null 3<&-';
/** The same for a program with a group of its own: all that it has started ends with it. */
const TIE_GROUP = 'exec 3<&0; { read -r _ <&3; kill -9 -$$; } & exec "$@" </dev/null 3<&-';
/**
 * A program that does not outlive the daemon, even one that crashed: the pipe between them closes with it, and who reads
 * there ends the program. The program takes the place of the shell, so its number is the one that `spawn` gives.
 * `group`: that is also the number of a group of its own then.
 */
export const tied = (
  program: string,
  args: readonly string[],
  { group = false }: { group?: boolean } = {},
): ChildProcess =>
  spawn('/bin/sh', ['-c', group ? TIE_GROUP : TIE, 'sh', program, ...args], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {},
    cwd: '/',
    detached: group,
  });

const asked = (program: string, args: readonly string[]): Promise<number> =>
  new Promise((resolve, reject) => {
    execFile(program, [...args], { env: {} }, (e, out) =>
      e === null
        ? resolve(Number(out.trim()))
        : reject(new Error(`${basename(program)} gave no answer`, { cause: e })),
    );
  });
export const residentKb = (pid: number): Promise<number> =>
  asked('/bin/ps', ['-o', 'rss=', '-p', String(pid)]);
/** 1 is normal; 2 and 4 say that macOS is short of memory. */
export const memoryPressure = (): Promise<number> =>
  asked('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']);
