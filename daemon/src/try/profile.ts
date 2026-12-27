import { ONLY_OWN_PROCESSES } from '../tools/shell/profile.ts';
import type { Runtime } from '../tools/shell/runtime.ts';

const quoted = (path: string): string => `"${path.replace(/[\\"]/g, '\\$&')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', paths: readonly string[]): string =>
  paths.map((p) => `(${kind} ${quoted(p)})`).join(' ');

/** Those that a gateway opens in `run/`. */
const SOCKETS = ['gateway.sock', 'pairing.sock'];
/** They leave the group of the process, or make what is there after its end. */
const KEPT_CALLS = ['setsid', 'setpgid', 'shmget', 'semget', 'msgget'];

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
 * and every other program are refused, and it starts no process, so with its end nothing of it is left. Every path is a
 * real one. The last rule that fits wins.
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
    // The rules of the system open these two: the data volume has a second name in the one, and the other is for everybody.
    '(deny file-read* (subpath "/System/Volumes"))',
    '(allow file-read* (subpath "/System/Volumes/Preboot/Cryptexes"))',
    '(deny file-write* (subpath "/cores"))',
    // `sandbox-exec` becomes the program by this. There is no `process-fork`, so nothing else ever runs.
    `(allow process-exec* ${each('literal', [runtime.program])})`,
    '(deny process-fork)',
    `(allow file-read* (literal "/") ${each('literal', [runtime.program])} ${each('subpath', [program, ...runtime.libraries])})`,
    `(allow file-read-metadata ${each('path-ancestors', [runtime.program, program, data, ...runtime.libraries])})`,
    `(allow file-read* file-write* file-link ${each('subpath', [data])})`,
    // The folder itself stays what it is, and no name in it leads out of it: the next start, and whoever takes the copy
    // away, find a folder and files.
    `(deny file-write-unlink file-write-create ${each('literal', [data])})`,
    '(deny file-write-create (vnode-type SYMLINK))',
    // What is locked, or belongs to another list of rights, could not be taken away.
    '(deny file-write-flags file-write-acl file-write-setugid file-mknod)',
    `(allow file-read* file-write-data ${each('literal', [door])})`,
    '(deny network*)',
    `(allow network-bind network-inbound ${SOCKETS.map((name) => `(local unix-socket (path-literal ${quoted(`${data}/run/${name}`)}))`).join(' ')})`,
    `(allow network-outbound (remote unix-socket (path-literal ${quoted(door)})))`,
    `(deny syscall-unix ${KEPT_CALLS.map((name) => `(syscall-number SYS_${name})`).join(' ')})`,
  ].join('\n');
}
