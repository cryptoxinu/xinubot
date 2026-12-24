import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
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
    '(allow process-info* sysctl-read)',
    `(allow process-exec* (literal ${text(p.program)}))`,
    `(allow file-read* (subpath ${text(dirname(p.program))}) (literal ${text(p.file)}) (literal "/"))`,
    `(allow file-read* file-write* (literal ${text(p.socket)}))`,
    '(deny network*)',
    `(allow network-bind network-inbound (local unix-socket (path-literal ${text(p.socket)})))`,
  ].join('\n');
}

const FLAGS = [
  ...['--embedding', '--pooling', 'mean', '--device', 'none', '-ngl', '0', '-c', '2048', '-np', '1'],
  ...['-b', '2048', '-ub', '2048', '-t', '4', '--offline', '--no-webui', '--log-disable'],
];

/** The program in its sandbox, with an empty environment. */
export function sandboxed(p: PinnedModel, socket: string): ChildProcess {
  const [program, file] = [realpathSync(p.program), realpathSync(p.file)];
  // The folder of the socket by its real name, which is the one that the system compares.
  const real = `${realpathSync(dirname(socket))}/${socket.slice(dirname(socket).length + 1)}`;
  const profile = profileFor({ program, file, socket: real });
  return spawn('/usr/bin/sandbox-exec', ['-p', profile, program, '-m', file, '--host', real, ...FLAGS], {
    stdio: 'ignore',
    env: {},
    cwd: '/',
  });
}

export const residentKb = (pid: number): Promise<number> =>
  new Promise((resolve, reject) => {
    execFile('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { env: {} }, (e, out) =>
      e === null ? resolve(Number(out.trim())) : reject(new Error('no such process', { cause: e })),
    );
  });
