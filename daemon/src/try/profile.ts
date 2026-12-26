import { ONLY_OWN_PROCESSES } from '../tools/shell/profile.ts';
import type { Runtime } from '../tools/shell/runtime.ts';

const quoted = (path: string): string => `"${path.replace(/[\\"]/g, '\\$&')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', paths: readonly string[]): string =>
  paths.map((p) => `(${kind} ${quoted(p)})`).join(' ');

/** Those that a gateway opens in `run/`. */
const SOCKETS = ['gateway.sock', 'pairing.sock'];

export interface TryPlaces {
  runtime: Runtime;
  /** The folder of the program, with what it reads beside itself. */
  program: string;
  /** Its data, the one folder in which it writes. */
  data: string;
  /** The socket of the door to the models. */
  door: string;
}

/**
 * The first wall of a try-out (R-569): the sandbox of macOS. The process reads itself and the libraries of the system,
 * writes in its own folder, and opens the one door. Every network, every service of the Mac, and thus also the Keychain,
 * and every other program are refused. Every path is a real one.
 */
export function tryProfile({ runtime, program, data, door }: TryPlaces): string {
  return [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(allow sysctl-read)',
    ...ONLY_OWN_PROCESSES,
    '(deny mach-lookup)',
    '(deny mach-register)',
    `(allow process-exec* ${each('literal', [runtime.program])})`,
    `(allow file-read* (literal "/") ${each('literal', [runtime.program])} ${each('subpath', [program, ...runtime.libraries])})`,
    `(allow file-read-metadata ${each('path-ancestors', [runtime.program, program, data, ...runtime.libraries])})`,
    // Whoever may write a database asks who else can read it.
    '(allow file-read* process-exec* (literal "/bin/ls"))',
    '(allow process-fork)',
    `(allow file-read* file-write* ${each('subpath', [data])})`,
    `(allow file-read* file-write-data ${each('literal', [door])})`,
    '(deny network*)',
    `(allow network-bind network-inbound ${SOCKETS.map((name) => `(local unix-socket (path-literal ${quoted(`${data}/run/${name}`)}))`).join(' ')})`,
    `(allow network-outbound (remote unix-socket (path-literal ${quoted(door)})))`,
  ].join('\n');
}
