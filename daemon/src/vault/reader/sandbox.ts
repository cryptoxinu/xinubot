import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';

/** What the build names: the program, and the model with its digest. */
export interface PinnedReader {
  program: string;
  file: string;
  sha256: string;
}

const text = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;

/**
 * What the program may do: read itself, the system's libraries and the model, compute on the graphics part, and open its
 * own socket. The rest is refused, every address of a network above all.
 */
export function profileFor({
  program,
  file,
  socket,
}: {
  program: string;
  file: string;
  socket: string;
}): string {
  return [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(allow process-info* sysctl-read)',
    `(allow process-exec* (literal ${text(program)}))`,
    `(allow file-read* (subpath ${text(dirname(program))}) (literal ${text(file)}) (literal "/"))`,
    `(allow file-read* file-write* (literal ${text(socket)}))`,
    '(allow iokit-open (iokit-user-client-class "AGXDeviceUserClient") (iokit-user-client-class "IOSurfaceRootUserClient"))',
    '(allow mach-lookup (global-name "com.apple.MTLCompilerService"))',
    '(deny network*)',
    `(allow network-bind network-inbound (local unix-socket (path-literal ${text(socket)})))`,
  ].join('\n');
}

/** Two threads (R-168), one message at a time, no thinking, and nothing written down. */
const FLAGS = [
  ...['-ngl', '99', '-c', '4096', '-np', '1', '-t', '2', '--jinja', '--reasoning-budget', '0'],
  ...['--offline', '--no-webui', '--no-slots', '--log-disable'],
];

/** The pipe gets a number of its own first: some shells give what runs behind an empty input in place of theirs. */
const TIE = 'exec 3<&0; { read -r _ <&3; kill -9 $$; } & exec "$@" </dev/null 3<&-';

/**
 * The program in its sandbox, with an empty environment. It does not outlive the daemon, even one that crashed: the pipe
 * between them closes with it, and who reads there ends the program.
 */
export function sandboxed(p: PinnedReader, socket: string): ChildProcess {
  const [program, file] = [realpathSync(p.program), realpathSync(p.file)];
  // The folder of the socket by its real name, which is the one that the system compares.
  const real = `${realpathSync(dirname(socket))}/${basename(socket)}`;
  const profile = profileFor({ program, file, socket: real });
  const args = ['-p', profile, program, '-m', file, '--host', real, ...FLAGS];
  return spawn('/bin/sh', ['-c', TIE, 'sh', '/usr/bin/sandbox-exec', ...args], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {},
    cwd: '/',
  });
}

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
