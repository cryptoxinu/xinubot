import type { Layer } from '../paths/folders.ts';
import { isIn } from '../paths/guard.ts';
import { sensitivePatterns } from '../paths/sensitive.ts';
import type { Runtime } from './runtime.ts';

/** What one job may touch. Every path is a real one. */
export interface Reach {
  /** Single files and whole folders it may read. */
  readFiles: readonly string[];
  readRoots: readonly string[];
  writeRoots: readonly string[];
  /** Folders for reading from which programs may be started too: the pinned copy of a server that the owner approved. */
  startRoots?: readonly string[];
  /** Files that came from outside: they are never started. */
  noStart: readonly string[];
  /** Folders from which nothing is started, also where it may write in them. */
  noStartRoots?: readonly string[];
  /** Names the job may neither remove nor replace, even inside a writable root. */
  fixedNames?: readonly string[];
  /** Files that it may not even read, nor give another name. */
  noRead: readonly string[];
  /**
   * The folders of the owner, as `Folders.layers` orders them, and the data folder of the daemon, which none opens. A
   * closed one stays closed in a root of the job, too, and one for reading only is not written in one.
   */
  owner?: { layers: readonly Layer[]; data: string };
}
/** What a job has besides its files. `mark`: the name by which the keeper knows its processes (`mac-system.ts`). */
export interface Given {
  developer: string | null;
  runtime?: Runtime | null;
  mark?: string;
  /** The port of this Mac behind which our own proxy decides where the job may go. */
  proxy?: number;
  /** Other ports of this Mac on which the daemon itself waits for this one job. */
  ports?: readonly number[];
  /** It reaches the service that keeps the settings of all programs, which then tells it none of them. */
  asksPreferences?: boolean;
  /** Its own parts speak with each other over ports of this Mac. It may wait there, and reaches none by this. */
  listens?: boolean;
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
  ...[
    '/private/etc/localtime',
    '/private/var/db/timezone',
    '/private/etc/shells',
    '/private/etc/paths',
    '/private/var/select/sh',
  ],
  ...['/private/etc/ssl/openssl.cnf', '/private/etc/ssl/cert.pem', '/private/var/db/dyld'],
];
const KEPT_SIGNALS = ['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU', 'SIGCONT'];
const KEPT_CALLS = ['setsid', 'setpgid', 'shmget', 'semget', 'msgget'];
const DEVICES = ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom'];

/**
 * The arguments and the environment of other programs can hold keys. The system hands them out when either of two rules
 * lets it, the one for the name of the question or the one for the process, so both must refuse. `(deny default)` says
 * nothing of `process-info`, and `(target others)` leaves out whoever shares the process group: a program that the
 * daemon starts without a group of its own would read the daemon. `same-sandbox` is this one job: another with the same
 * rules is not in it. They come after a rule that allows `sysctl-read`.
 */
export const ONLY_OWN_PROCESSES = [
  '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
  '(deny process-info*)',
  '(allow process-info* (target same-sandbox))',
];

const LIBRARIES = `(literal "/") ${[
  ...['/usr/lib', '/System/Library', '/System/Volumes/Preboot/Cryptexes'],
  ...['/private/var/db/dyld', '/private/var/db/timezone', '/private/etc/localtime'],
]
  .map((path) => `(subpath "${path}")`)
  .join(' ')}`;
const LINKS = '(literal "/etc") (literal "/tmp") (literal "/var")';
const CHANCE = '(literal "/dev/random") (literal "/dev/urandom")';
/**
 * What a program needs to start that reaches nobody: the libraries of the system, the time zone and an empty device. The
 * file `system.sb` of macOS is not taken in for that. It gives services and a socket by their names, a later rule without
 * a name takes none of them back, and with each macOS there are others in it. Whoever needs one names it.
 */
export const STARTS_ALONE = [
  '(allow sysctl-read)',
  ...ONLY_OWN_PROCESSES,
  // The connections of all programs, and the number by which this Mac is known.
  '(deny sysctl-read (sysctl-name-prefix "net.") (sysctl-name "kern.uuid"))',
  '(deny iokit-get-properties)',
  `(allow file-read* ${LIBRARIES})`,
  `(allow file-read-metadata ${LINKS})`,
  '(allow file-read* file-write-data (literal "/dev/null"))',
  `(allow file-read* ${CHANCE})`,
];
/**
 * What those rules open. Who refuses the question whether a file is there must still allow it of these: macOS 27.3 asks
 * it before it opens one, and ends a program whose libraries are not there.
 */
export const STARTS_SEES = `${LIBRARIES} ${LINKS} (literal "/dev/null") ${CHANCE}`;

const quoted = (path: string): string => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', paths: readonly string[]): string =>
  paths.map((p) => `(${kind} ${quoted(p)})`).join(' ');
/** A rule without a filter would hold for everything, so one without paths is left out. */
const rule = (says: string, filters: string): string => (filters === '' ? '' : `(${says} ${filters})`);

const rootsOf = ({ readRoots, writeRoots }: Reach): string[] => [...new Set([...readRoots, ...writeRoots])];
/** What is closed inside the roots of a job. */
function closedIn(r: Reach): string[] {
  const shut = (r.owner?.layers ?? []).flatMap((l) => (l.folder === null ? [l.path] : []));
  return [...shut, ...(r.owner === undefined ? [] : [r.owner.data])].filter((path) =>
    rootsOf(r).some((root) => isIn(path, root)),
  );
}
/** What the owner opened for reading only inside the roots that a job may write. */
const fixedIn = (r: Reach): string[] =>
  (r.owner?.layers ?? []).flatMap(({ path, folder }) =>
    folder?.access === 'read' && r.writeRoots.some((root) => isIn(path, root)) ? [path] : [],
  );
/** The roots that lie in one of these folders. */
const rootsWithin = (r: Reach, folders: readonly string[]): string[] =>
  rootsOf(r).filter((root) => folders.some((path) => root !== path && isIn(root, path)));

/**
 * What the roots of a job must not open: a closed folder inside one of them, the data folder of the daemon, and writing
 * in a folder that is for reading only. A root that lies inside of such a folder is open again. `says`: the rule for a
 * closed folder, the one for a folder that is only read, and the ones for such a root.
 */
function closedWithin(
  r: Reach,
  says: { closed: string; fixed?: string; open: (root: string) => readonly string[] },
): string[] {
  const { closed: shut, fixed } = says;
  const less = [
    ...closedIn(r).map((path) => ({ path, rules: [shut] })),
    ...(fixed === undefined ? [] : fixedIn(r).map((path) => ({ path, rules: [fixed] }))),
  ];
  const again = rootsWithin(
    r,
    less.map(({ path }) => path),
  );
  // Of two for one path the one that gives less comes last, and so wins.
  return [...again.map((path) => ({ path, rules: says.open(path) })), ...less]
    .sort((x, y) => x.path.length - y.path.length)
    .flatMap(({ path, rules }) => rules.map((r) => rule(r, each('subpath', [path]))));
}

/**
 * The macOS sandbox of one job (rule 19). It denies by default, the last rule that fits wins, and every process that
 * the job starts is in it for good. No network, no service, no other process: only what is listed.
 */
export function profile(
  r: Reach,
  { developer, runtime = null, mark, proxy, ports = [], asksPreferences = false, listens = false }: Given,
): string {
  const tools = developer === null ? [] : [developer];
  const sensitive = sensitivePatterns()
    .map((p) => `(regex #"${p}")`)
    .join('\n  ');
  const reading = [...r.readRoots, ...r.writeRoots];
  const program = runtime === null ? [] : [runtime.program];
  const libraries = runtime?.libraries ?? [];
  // The last rule that fits wins, so what lies deeper comes later: a closed folder in an open one stays closed.
  const { layers = [], data } = r.owner ?? {};
  const kept = [...closedIn(r), ...fixedIn(r)];
  const ours = data === undefined ? [] : [...reading, ...r.readFiles].filter((path) => isIn(path, data));
  const owner = layers.map(({ path, folder }) =>
    folder === null
      ? rule('deny file-read* file-write* file-link', each('subpath', [path]))
      : rule('allow file-read*', each('subpath', [path])),
  );
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    '(allow sysctl-read)',
    ...ONLY_OWN_PROCESSES,
    // The sockets and connections of all programs, and which of them uses which device.
    '(deny sysctl-read (sysctl-name-prefix "net."))',
    // The list of the Mac's own network interfaces, which programs ask for as they start.
    '(allow sysctl-read (sysctl-name "net.routetable.0.0.3.0"))',
    '(deny iokit-get-properties)',
    // A job may end its own processes. To halt them and let them go on is the keeper's alone, which halts all first.
    '(allow signal (target same-sandbox))',
    rule('deny signal', KEPT_SIGNALS.map((name) => `(signal-number ${name})`).join(' ')),
    // No service has this name.
    ...(mark === undefined ? [] : [`(allow mach-lookup (global-name ${quoted(mark)}))`]),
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
      each(
        'path-ancestors',
        layers.flatMap((l) => (l.folder === null ? [] : [l.path])),
      ),
    ),
    ...owner,
    data === undefined ? '' : rule('deny file-read* file-write* file-link', each('subpath', [data])),
    '',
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
    ...closedWithin(r, {
      closed: 'deny file-read* file-write* file-link',
      fixed: 'deny file-write* file-link',
      open: (root) => ['allow file-read*', ...(r.writeRoots.includes(root) ? ['allow file-write*'] : [])],
    }),
    // With a folder around it under another name, it would lie where nothing closes it. A root inside stays, too.
    rule(
      'deny file-write-unlink',
      [each('path-ancestors', kept), each('literal', rootsWithin(r, kept))].filter(Boolean).join(' '),
    ),
    rule('deny file-write-unlink file-write-create', each('literal', r.fixedNames ?? [])),
    // What we give a job lies in the data folder. A closed folder of the owner is none of these places.
    rule('allow file-read-metadata', each('path-ancestors', ours)),
    rule(
      'allow file-read*',
      each(
        'literal',
        ours.filter((path) => r.readFiles.includes(path)),
      ),
    ),
    // A whole folder is cloned in one step, with what is closed inside.
    '(deny file-clone)',
    // A file that is locked, belongs to another list of rights or is a device could not be cleared away.
    '(deny file-write-flags file-write-acl file-write-setugid file-mknod)',
    '',
    rule(
      'allow process-exec',
      each('subpath', [...PROGRAMS, ...tools, ...r.writeRoots, ...(r.startRoots ?? [])]),
    ),
    ...closedWithin(r, {
      closed: 'deny process-exec',
      open: (root) =>
        [...r.writeRoots, ...(r.startRoots ?? [])].includes(root) ? ['allow process-exec'] : [],
    }),
    rule('deny process-exec', each('literal', [...NEVER, ...r.noStart])),
    rule('deny process-exec', each('subpath', r.noStartRoots ?? [])),
    rule('deny file-read* file-link', each('literal', r.noRead)),
    // Under another name nothing would be known of it.
    rule(
      'deny file-write-unlink',
      [each('literal', r.noRead), each('path-ancestors', r.noRead)].filter(Boolean).join(' '),
    ),
    '',
    `(deny file-read* file-write* file-link process-exec\n  ${sensitive})`,
    // The runtime that ships lies in our own app, which is on that list. This one file is open, and nothing beside it.
    rule('allow file-read* process-exec', each('literal', program)),
    ...[...(proxy === undefined ? [] : [proxy]), ...ports].map(
      (port) => `(allow network-outbound (remote tcp "localhost:${port}"))`,
    ),
    ...(listens ? ['(allow network-bind network-inbound (local tcp "localhost:*"))'] : []),
    // It is asked in two parts, each with a mark in memory for "something has changed". What it may tell is a rule of its
    // own, `user-preference-read`, and that one is given to nobody.
    ...(asksPreferences
      ? [
          '(allow mach-lookup (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon"))',
          '(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs."))',
        ]
      : []),
    // The first two leave the group of the job. What the others make would be there after its end.
    rule('deny syscall-unix', KEPT_CALLS.map((name) => `(syscall-number SYS_${name})`).join(' ')),
    '',
  ].join('\n');
}
