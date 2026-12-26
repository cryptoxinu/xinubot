import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { ONLY_OWN_PROCESSES } from '../../tools/shell/profile.ts';
import type { PinnedModel } from './child.ts';

const text = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;

/**
 * What the program may do: read itself, the system's libraries and the model, and open its own socket. The rest is
 * refused, every address of a network above all.
 */
export function profileFor(p: { program: string; file: string; socket: string }): string {
  return [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(allow sysctl-read)',
    ...ONLY_OWN_PROCESSES,
    `(allow process-exec* (literal ${text(p.program)}))`,
    `(allow file-read* (subpath ${text(dirname(p.program))}) (literal ${text(p.file)}) (literal "/"))`,
    `(allow file-read* file-write* (literal ${text(p.socket)}))`,
    '(deny network*)',
    `(allow network-bind network-inbound (local unix-socket (path-literal ${text(p.socket)})))`,
  ].join('\n');
}

/**
 * Two threads (R-300). A thread too many waits at every step for a processor: with four on a Mac of three, a batch took
 * 40 seconds in place of one and a half, and no question had its vector in time. Beside a build machine every Mac is so.
 */
export const FLAGS = [
  ...['--embedding', '--device', 'none', '-ngl', '0', '-c', '2048', '-np', '1'],
  ...['-b', '2048', '-ub', '2048', '-t', '2', '--offline', '--no-webui', '--log-disable'],
];

/** The program in its sandbox, with an empty environment. */
export function sandboxed(p: PinnedModel, socket: string): ChildProcess {
  const [program, file] = [realpathSync(p.program), realpathSync(p.file)];
  // The folder of the socket by its real name, which is the one that the system compares.
  const real = `${realpathSync(dirname(socket))}/${socket.slice(dirname(socket).length + 1)}`;
  const profile = profileFor({ program, file, socket: real });
  const flags = ['-m', file, '--host', real, '--pooling', p.pooling ?? 'mean', ...FLAGS];
  return tied('/usr/bin/sandbox-exec', ['-p', profile, program, ...flags]);
}

/** The pipe gets a number of its own first: some shells give what runs behind an empty input in place of theirs. */
const TIE = 'exec 3<&0; { read -r _ <&3; kill -9 $$; } & exec "$@" </dev/null 3<&-';
/**
 * A program that does not outlive the daemon, even one that crashed: the pipe between them closes with it, and who reads
 * there ends the program. The program takes the place of the shell, so its number is the one that `spawn` gives.
 */
export const tied = (program: string, args: readonly string[]): ChildProcess =>
  spawn('/bin/sh', ['-c', TIE, 'sh', program, ...args], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {},
    cwd: '/',
  });

export const residentKb = (pid: number): Promise<number> =>
  new Promise((resolve, reject) => {
    execFile('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { env: {} }, (e, out) =>
      e === null ? resolve(Number(out.trim())) : reject(new Error('no such process', { cause: e })),
    );
  });
