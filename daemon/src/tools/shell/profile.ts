import { sensitivePatterns } from '../paths/sensitive.ts';
import type { Runtime } from './runtime.ts';

/** What one job may touch. Every path is a real one. */
export interface Reach {
  /** Single files and whole folders it may read. */
  readFiles: readonly string[];
  readRoots: readonly string[];
  writeRoots: readonly string[];
  /** Files that came from outside: they are never started. */
  noStart: readonly string[];
  /** Files that it may not even read. */
  noRead: readonly string[];
}

const TOOLS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/libexec', '/usr/lib', '/usr/share', '/System'];
/** Where programs may be started from, besides the workspace. */
const PROGRAMS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/libexec', '/System/Library/Frameworks'];
/** They speak to a service that would act outside the sandbox. The services are shut off too; this says no earlier. */
const NEVER = [
  ...['/usr/bin/open', '/usr/bin/osascript', '/usr/bin/security', '/bin/launchctl', '/usr/bin/automator'],
  ...['/usr/bin/shortcuts', '/usr/sbin/screencapture', '/usr/bin/crontab', '/usr/bin/at', '/usr/bin/batch'],
  ...['/usr/bin/sandbox-exec', '/usr/bin/sudo', '/usr/bin/su', '/usr/bin/login', '/usr/bin/pbpaste'],
];
/** Settings of the system that common programs need and that name nobody. */
const SETTINGS = [
  ...['/private/etc/localtime', '/private/var/db/timezone', '/private/etc/shells', '/private/etc/paths'],
  ...['/private/etc/ssl/openssl.cnf', '/private/etc/ssl/cert.pem', '/private/var/db/dyld'],
];
const DEVICES = ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom'];

const quoted = (path: string): string => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', paths: readonly string[]): string =>
  paths.map((p) => `(${kind} ${quoted(p)})`).join(' ');
/** A rule without a filter would hold for everything, so one without paths is left out. */
const rule = (says: string, filters: string): string => (filters === '' ? '' : `(${says} ${filters})`);

/**
 * The macOS sandbox of one job (rule 19). It denies by default, the last rule that fits wins, and every process that
 * the job starts is in it for good. No network, no service, no other process: only what is listed.
 */
export function profile(r: Reach, developer: string | null, runtime: Runtime | null = null): string {
  const tools = developer === null ? [] : [developer];
  const sensitive = sensitivePatterns()
    .map((p) => `(regex #"${p}")`)
    .join('\n  ');
  const reading = [...r.readRoots, ...r.writeRoots];
  const program = runtime === null ? [] : [runtime.program];
  const libraries = runtime?.libraries ?? [];
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    '(allow sysctl-read)',
    '(allow process-info* (target self))',
    // By this the supervisor finds and ends what the job has left, and nothing else on the Mac.
    '(allow signal (target same-sandbox))',
    '',
    rule('allow file-read*', [each('subpath', [...TOOLS, ...tools]), each('literal', ['/'])].join(' ')),
    // The whole data volume has a second name in there.
    '(deny file-read* (subpath "/System/Volumes"))',
    '(allow file-read* (subpath "/System/Volumes/Preboot/Cryptexes"))',
    rule('allow file-read*', each('subpath', SETTINGS)),
    rule('allow file-read* file-write-data', each('literal', DEVICES)),
    '(allow file-read* file-write-data (subpath "/dev/fd"))',
    rule(
      'allow file-read-metadata',
      each('path-ancestors', [...reading, ...r.readFiles, ...SETTINGS, ...tools, ...program, ...libraries]),
    ),
    // The links by which the system folders are known.
    '(allow file-read-metadata (literal "/etc") (literal "/tmp") (literal "/var"))',
    '',
    rule(
      'allow file-read*',
      [each('literal', r.readFiles), each('subpath', [...reading, ...libraries])].filter(Boolean).join(' '),
    ),
    rule('allow file-write*', each('subpath', r.writeRoots)),
    // A file that is locked, belongs to another list of rights or is a device could not be cleared away.
    '(deny file-write-flags file-write-acl file-write-setugid file-mknod)',
    '',
    rule('allow process-exec', each('subpath', [...PROGRAMS, ...tools, ...r.writeRoots])),
    rule('deny process-exec', each('literal', [...NEVER, ...r.noStart])),
    rule('deny file-read* file-link', each('literal', r.noRead)),
    '',
    `(deny file-read* file-write* file-link process-exec\n  ${sensitive})`,
    // The runtime that ships lies in our own app, which is on that list. This one file is open, and nothing beside it.
    rule('allow file-read* process-exec', each('literal', program)),
    // A process that leaves the group of its job would be harder to find at the end.
    '(deny syscall-unix (syscall-number SYS_setsid) (syscall-number SYS_setpgid))',
    '',
  ].join('\n');
}
