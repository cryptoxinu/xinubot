import { STARTS_ALONE } from '../tools/shell/profile.ts';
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
 * writes in its own folder, and opens the one door. Whatever is not named here is refused: every network, every service of
 * the Mac, its log and thus also the Keychain, and every other program. It starts no process, so with its end nothing of
 * it is left. Every path is a real one. The last rule that fits wins, but no rule without a name takes back what one with a
 * name has given; so nothing is taken in from a file of macOS (`STARTS_ALONE`).
 */
export function tryProfile({ runtime, program, data, door }: TryPlaces): string {
  const reads = [`(literal ${quoted(runtime.program)})`, each('subpath', [program, ...runtime.libraries])];
  const above = each('path-ancestors', [runtime.program, program, data, ...runtime.libraries]);
  return [
    '(version 1)',
    '(deny default)',
    ...STARTS_ALONE,
    // Else it could ask of any name whether the Mac has such a file, as version 1 leaves this question open.
    '(deny file-test-existence)',
    `(allow file-test-existence ${[...reads, each('subpath', [data]), above].join(' ')})`,
    // `sandbox-exec` becomes the program by this. There is no `process-fork`, so nothing else ever runs.
    `(allow process-exec* ${each('literal', [runtime.program])})`,
    `(allow file-read* ${reads.join(' ')})`,
    `(allow file-read-metadata ${above})`,
    `(allow file-read* file-write* file-link ${each('subpath', [data])})`,
    // The folder itself stays what it is, and no name in it leads out of it: the next start, and whoever takes the copy
    // away, find a folder and files.
    `(deny file-write-unlink file-write-create ${each('literal', [data])})`,
    '(deny file-write-create (vnode-type SYMLINK))',
    // What is locked, or belongs to another list of rights, could not be taken away.
    '(deny file-write-flags file-write-acl file-write-setugid)',
    `(allow file-read* file-write-data ${each('literal', [door])})`,
    `(allow network-bind network-inbound ${SOCKETS.map((name) => `(local unix-socket (path-literal ${quoted(`${data}/run/${name}`)}))`).join(' ')})`,
    `(allow network-outbound (remote unix-socket (path-literal ${quoted(door)})))`,
    `(deny syscall-unix ${KEPT_CALLS.map((name) => `(syscall-number SYS_${name})`).join(' ')})`,
  ].join('\n');
}
