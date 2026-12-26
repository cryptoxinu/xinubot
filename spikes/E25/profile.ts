import { realpathSync } from 'node:fs';
import { ownRuntime } from '../../daemon/src/tools/shell/runtime.ts';

const text = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', all: readonly string[]): string =>
  all.map((p) => `(${kind} ${text(p)})`).join(' ');

/** The system's libraries, which every program loads. */
const SYSTEM = ['/usr/lib', '/System/Library', '/System/Volumes/Preboot/Cryptexes', '/private/var/db/dyld'];
const SETTINGS = ['/private/etc/localtime', '/private/var/db/timezone', '/private/etc/ssl/openssl.cnf'];
const DEVICES = ['/dev/null', '/dev/random', '/dev/urandom'];

export interface Given {
  /** The one program that starts: Node, or a probe in its place. */
  program: string;
  /** What that program needs beside itself. The Node that ships needs nothing. */
  libraries?: readonly string[];
  /** The files of `xinu-house` itself. */
  files: readonly string[];
  /** `house/` of the data folder. */
  dir: string;
  /** For the simulated house alone, which lives on this Mac. */
  loopback?: boolean;
  /** Rules to try on top. The last one that fits wins. */
  more?: readonly string[];
}

/**
 * The sandbox of `xinu-house` (R-462, point 8). Matter and the listening need datagrams and nothing else, so there is no
 * TCP in either direction and no service of the system at all: not even the one that knows names.
 */
export function houseProfile(g: Given): string {
  const [program, dir] = [realpathSync(g.program), realpathSync(g.dir)];
  const files = g.files.map((f) => realpathSync(f));
  const libraries = (g.libraries ?? []).map((f) => realpathSync(f));
  return [
    '(version 1)',
    '(deny default)',
    `(allow process-exec ${each('literal', [program])})`,
    '(allow sysctl-read)',
    // The arguments of other programs, and the connections of all of them (R-534).
    '(deny sysctl-read (sysctl-name-prefix "kern.proc") (sysctl-name-prefix "net."))',
    '(allow sysctl-read (sysctl-name "net.routetable.0.0.3.0"))',
    '(deny process-info*)',
    '(allow process-info* (target self))',
    '(allow signal (target self))',
    `(allow file-read* ${each('literal', ['/', program, ...files, ...SETTINGS])} ${each('subpath', [...SYSTEM, ...SETTINGS, ...libraries])})`,
    `(allow file-read-metadata ${each('path-ancestors', [program, dir, ...files, ...SETTINGS, ...libraries])} (literal "/etc") (literal "/var") (literal "/tmp"))`,
    `(allow file-read* file-write-data ${each('literal', DEVICES)})`,
    `(allow file-read* file-write* file-link ${each('subpath', [dir])})`,
    '(deny file-write-mode file-write-flags file-write-acl file-write-setugid file-mknod file-clone)',
    // The serial number of this Mac.
    '(deny iokit-get-properties)',
    // Nothing that was written into `house/` becomes code.
    '(deny file-map-executable)',
    `(allow file-map-executable ${each('literal', [program])} ${each('subpath', [...SYSTEM, ...libraries])})`,
    `(deny process-exec ${each('subpath', [dir])})`,
    '(allow system-socket)',
    '(allow network-bind (local udp "*:*"))',
    '(allow network-inbound (local udp "*:*"))',
    '(allow network-outbound (remote udp4 "*:*") (remote udp6 "*:*"))',
    ...(g.loopback === true
      ? []
      : ['(deny network-outbound (remote udp4 "localhost:*") (remote udp6 "localhost:*"))']),
    ...(g.more ?? []),
  ].join('\n');
}

/** Node as it runs here, with the libraries that a Node of a package manager has beside it. */
export const nodeHere = (): { program: string; libraries: readonly string[] } => ownRuntime();
export const SANDBOX = '/usr/bin/sandbox-exec';
