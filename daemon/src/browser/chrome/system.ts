import { execFile } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

export interface Proc {
  pid: number;
  ppid: number;
  /** The group it is in, named by the process that began it. */
  pgid: number;
  /** When it began, to the second. With the id it names one process. */
  startedAt: number;
  command: string;
  /** Present on the Mac after the kernel confirms the row. */
  uid?: number;
  startedMicros?: number;
  executable?: string;
  /** Only the leader we saw at launch carries this into the final signal check. */
  pin?: ExecutablePin;
}
export interface SocketLine {
  pid: number;
  proto: 'TCP' | 'UDP' | 'unix';
  name: string;
  state: string;
}

/** What the browser asks of the Mac. A test gives an invented one for what it plants. */
export interface BrowserSystem {
  /**
   * Every process that names this profile folder, or is in one of these groups, and all their children. Fails when the Mac
   * does not say it: that is never an empty list.
   */
  processesOf(
    profile: string,
    groups?: ReadonlySet<number>,
    known?: ReadonlySet<number>,
    scope?: 'profile' | 'tree',
  ): Promise<Proc[]>;
  /** The sum of what the system charges to them, swapped and compressed pages included (H10). */
  footprint(pids: readonly number[]): Promise<number>;
  socketsOf(pids: readonly number[]): Promise<SocketLine[]>;
  /** Whether the app is the vendor's own, by its signature. */
  isGenuine(app: string): Promise<boolean>;
  /** Whether nobody but this account and root can change the app. */
  isSafe(app: string): Promise<boolean>;
  version(app: string): Promise<string>;
  /** Names this start of the Mac, for the record that Stop reads. */
  boot(): Promise<string>;
  /** Ends those that are still the ones that were seen. `may` is asked right before each signal, with no wait between. */
  end(ps: readonly Proc[], signal: 'SIGTERM' | 'SIGKILL', may?: () => boolean): Promise<void>;
}

const TEAM = 'EQHXZ8M8AV';
const ANSWER_MS = 20_000;

function out(file: string, args: readonly string[]): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    const o = {
      maxBuffer: 64 << 20,
      timeout: ANSWER_MS,
      env: { LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' },
    };
    execFile(file, args, o, (e, text) => {
      if (e === null) return resolve({ code: 0, text });
      // `lsof` ends with 1 when a process has nothing to list.
      if (typeof e.code === 'number') return resolve({ code: e.code, text });
      reject(new Error(`${file} gave no answer`));
    });
  });
}

async function all(): Promise<Proc[]> {
  const { code, text } = await out('/bin/ps', ['-axww', '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command=']);
  return wholeTable(code, text, process.pid);
}

export function wholeTable(code: number, text: string, self: number): Proc[] {
  const ps = code === 0 ? processesIn(text) : [];
  // This program is in every whole answer.
  if (!ps.some((p) => p.pid === self)) throw new Error('/bin/ps gave no whole answer');
  return ps;
}
/**
 * `pid ppid pgid stat Thu Dec 24 09:15:02 2026 /path/to/program --flags`. A line that cannot be read could be any process,
 * so then nothing is known. One that has ended and only waits to be collected is gone.
 */
export function processesIn(text: string): Proc[] {
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+\w{3}\s+(\w{3}\s+\d+\s+[\d:]+\s+\d{4})(?:\s+(.*))?$/.exec(
      line,
    );
    const [, pid, ppid, pgid, stat = '', at = '', command = ''] = m ?? [];
    const startedAt = Date.parse(`${at} UTC`) / 1000;
    if (m === null || Number.isNaN(startedAt)) throw new Error('/bin/ps gave a line that cannot be read');
    if (stat.startsWith('Z')) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), startedAt, command }];
  });
}
/** Those that name the folder or are in one of these groups, and whatever descends from them. */
export function familyOf(
  profile: string,
  ps: readonly Proc[],
  self: number,
  groups: ReadonlySet<number> = new Set(),
  known: ReadonlySet<number> = new Set(),
  scope: 'profile' | 'tree' = 'profile',
): Proc[] {
  // Only a recursive purge includes account folders. A sibling such as work2 never matches work.
  const names = (p: Proc): boolean =>
    `${p.command} `.includes(`=${profile} `) || (scope === 'tree' && p.command.includes(`=${profile}/`));
  const mine = new Set(
    ps
      .filter(
        (p) => p.pid !== self && (names(p) || groups.has(p.pgid) || groups.has(p.pid) || known.has(p.pid)),
      )
      .map((p) => p.pid),
  );
  for (let before = -1; before !== mine.size;) {
    before = mine.size;
    for (const p of ps) if (p.pid !== self && mine.has(p.ppid)) mine.add(p.pid);
  }
  if (ps.some((p) => p.pid > 1 && !p.command && !mine.has(p.pid)))
    throw new Error('the process list is missing arguments');
  return ps.filter((p) => mine.has(p.pid));
}

// As in the shell keeper, only a short-lived child has FFI. No command text is passed to it.
// proc_bsdinfo gives the account and the exact start, proc_pidpath the executable independently of argv.
const IDENTITIES = String.raw`
const { functions } = process.getBuiltinModule('node:ffi').dlopen('/usr/lib/libSystem.B.dylib', {
  proc_pidinfo: { arguments: ['int32', 'int32', 'uint64', 'pointer', 'int32'], return: 'int32' },
  getpgid: { arguments: ['int32'], return: 'int32' },
  proc_pidpath: { arguments: ['int32', 'pointer', 'uint32'], return: 'int32' },
});
const of = (pid) => {
  const info = Buffer.alloc(136);
  const path = Buffer.alloc(4096);
  const read = () => functions.proc_pidinfo(pid, 3, 0n, info, info.length) === info.length;
  if (!read()) return null;
  const start = info.subarray(120).toString('hex');
  const group = functions.getpgid(pid);
  const length = functions.proc_pidpath(pid, path, path.length);
  if (length <= 0 || !read() || start !== info.subarray(120).toString('hex')) return null;
  return [pid, group, info.readUInt32LE(16), info.readUInt32LE(20),
    Number(info.readBigUInt64LE(120)), Number(info.readBigUInt64LE(128)), path.toString('utf8', 0, length).replace(/\0+$/, '')];
};
for (const pid of process.argv.slice(1).map(Number)) process.stdout.write(JSON.stringify(of(pid)) + '\n');
`;

/** What the kernel says of each of these, in their order. Null: it says nothing of that one, or it changed meanwhile. */
async function kernelOf(pids: readonly number[]): Promise<unknown[]> {
  const { code, text } = await out(process.execPath, [
    '--experimental-ffi',
    '--disable-warning=ExperimentalWarning',
    '-e',
    IDENTITIES.replaceAll('\n', ' '),
    ...pids.map(String),
  ]);
  const lines = text.trimEnd().split('\n');
  if (code !== 0 || lines.length !== pids.length) throw new Error('incomplete process identities');
  return lines.map((line): unknown => JSON.parse(line));
}
/** The process of the table with what the kernel says of it. Null: the two do not speak of the same one. */
function confirmed(p: Proc, row: unknown): Proc | null {
  if (!Array.isArray(row)) return null;
  const [pid, group, parent, uid, seconds, micros, executable] = row as unknown[];
  if (
    pid !== p.pid ||
    group !== p.pgid ||
    parent !== p.ppid ||
    seconds !== p.startedAt ||
    typeof uid !== 'number' ||
    !Number.isSafeInteger(uid) ||
    typeof micros !== 'number' ||
    !Number.isInteger(micros) ||
    micros < 0 ||
    micros >= 1_000_000 ||
    typeof executable !== 'string' ||
    !executable.startsWith('/')
  )
    return null;
  return { ...p, uid, startedMicros: micros, executable };
}
/** So often is one looked at of which the kernel says nothing, or something else than the table. */
const MOST_IDENTITY_LOOKS = 6;
/**
 * Each of these as the kernel knows it. Chrome begins and ends processes all the time, also between the two answers: one
 * that is in no new and whole table has ended and is left out. One that is there still and that nobody can identify is
 * looked at again, and in the end nothing is known at all: it never counts as gone.
 */
export async function identifiedBy(
  mac: { table(): Promise<Proc[]>; kernel(pids: readonly number[]): Promise<unknown[]> },
  ps: readonly Proc[],
): Promise<Proc[]> {
  const found = new Map<number, Proc>();
  let open = ps;
  for (let look = 1; open.length > 0; look++) {
    const rows = await mac.kernel(open.map((p) => p.pid));
    const left = open.filter((p, i) => {
      const is = confirmed(p, rows[i]);
      if (is !== null) found.set(p.pid, is);
      return is === null;
    });
    if (left.length === 0) break;
    if (look === MOST_IDENTITY_LOOKS) throw new Error('incomplete process identities');
    const now = new Map((await mac.table()).map((p) => [p.pid, p]));
    open = left.flatMap((p) => {
      const there = now.get(p.pid);
      // With another start it is another process, which only has the number of the one that has ended.
      return there?.startedAt === p.startedAt ? [there] : [];
    });
  }
  return ps.flatMap((p) => found.get(p.pid) ?? []);
}
const identified = (ps: readonly Proc[]): Promise<Proc[]> =>
  identifiedBy({ table: all, kernel: kernelOf }, ps);

export interface ExecutablePin {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

function regularFile(path: string): ExecutablePin | null {
  if (!isAbsolute(path)) return null;
  try {
    const file = lstatSync(path, { bigint: true });
    return file.isFile() && file.ino > 0n ? { path, dev: file.dev, ino: file.ino } : null;
  } catch {
    return null;
  }
}

/** Take this before calling the library, even if it starts the child synchronously. */
export function pinExecutable(path: string): ExecutablePin {
  const pin = regularFile(path);
  if (pin === null) throw new Error('the browser executable cannot be identified');
  return pin;
}

/** proc_pidpath can name another hard link. Neither name may have been replaced with a symlink. */
export function matchesExecutable(pin: ExecutablePin, observed: string | undefined): boolean {
  if (observed === undefined || basename(observed) !== basename(pin.path)) return false;
  const matches = (path: string): boolean => {
    const file = regularFile(path);
    return file?.dev === pin.dev && file.ino === pin.ino;
  };
  if (!matches(pin.path)) return false;
  if (observed === pin.path) return true;
  if (!matches(observed)) return false;
  try {
    // A symlink in a parent directory is not a second hard link either.
    return realpathSync.native(observed) === observed;
  } catch {
    return false;
  }
}

export function identifiable(p: Proc): boolean {
  return (
    p.pid > 1 &&
    p.pid !== process.pid &&
    p.uid !== undefined &&
    p.uid === process.getuid?.() &&
    p.startedMicros !== undefined &&
    p.executable !== undefined
  );
}

/**
 * Soon after its start Chrome gives its own program a second name, a hard link in a folder of the Mac, and from then on the
 * kernel can call it by that one. So the first process, seen before that, is the same one under another name of that file.
 */
const mayBeRenamed = (a: Proc): boolean => a.pin !== undefined && a.executable === a.pin.path;

export function sameProcess(a: Proc, b: Proc): boolean {
  return (
    identifiable(a) &&
    a.pid === b.pid &&
    a.uid === b.uid &&
    a.startedAt === b.startedAt &&
    a.startedMicros === b.startedMicros &&
    (a.executable === b.executable || mayBeRenamed(a)) &&
    (a.pin === undefined || matchesExecutable(a.pin, b.executable))
  );
}

const UNITS: Readonly<Record<string, number>> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
/** What `footprint` says of each, in bytes. Null when one of them is missing, for a sum without it says nothing. */
export function footprintOf(text: string, pids: readonly number[]): number | null {
  const all = [...text.matchAll(/\[(\d+)\]:[^\n]*Footprint:[\s\S]*?phys_footprint: (\d+) B/g)];
  const found = new Map(all.map(([, pid, bytes]) => [Number(pid), Number(bytes)]));
  return pids.every((p) => found.has(p)) ? pids.reduce((sum, p) => sum + (found.get(p) ?? 0), 0) : null;
}
/** The same from `top`. */
export function footprintIn(text: string, pids: readonly number[]): number {
  let sum = 0;
  for (const line of text.split('\n')) {
    const m = /^(\d+)\*?\s+([\d.]+)([BKMG])/.exec(line);
    if (m !== null && pids.includes(Number(m[1]))) sum += Number(m[2]) * (UNITS[m[3] ?? 'B'] ?? 1);
  }
  return sum;
}

export function socketsIn(text: string, isUnix: boolean): SocketLine[] {
  const lines: SocketLine[] = [];
  let pid = 0;
  for (const l of text.split('\n')) {
    const [kind, value] = [l[0], l.slice(1)];
    const last = lines.at(-1);
    if (kind === 'p') pid = Number(value);
    else if (kind === 'f') lines.push({ pid, proto: isUnix ? 'unix' : 'TCP', name: '', state: '' });
    else if (last === undefined) continue;
    else if (kind === 'P' && !isUnix) last.proto = value === 'UDP' ? 'UDP' : 'TCP';
    else if (kind === 'n') last.name = value;
    else if (l.startsWith('TST=')) last.state = l.slice(4);
  }
  return lines;
}

/** What rule 4 stops Chrome for: something that listens, a way past the proxy, or a debugging socket. */
export function faultsIn(lines: readonly SocketLine[], proxyPort: number): string[] {
  return lines.flatMap(({ proto, state, name }) => {
    if (proto === 'TCP' && state === 'LISTEN') return [`it listens on ${name}`];
    if (proto === 'TCP' && name.includes('->') && !name.endsWith(`->127.0.0.1:${proxyPort}`))
      return ['it has a connection beside the proxy'];
    // A page that makes a peer connection has Chrome open UDP ports; with our flags nothing leaves by them.
    if (proto === 'UDP' && (name.includes('->') || name.endsWith(':5353')))
      return ['it uses UDP beside the proxy'];
    if (proto === 'unix' && /devtools|debug/i.test(name)) return ['it has a debugging socket'];
    return [];
  });
}

const ADMINISTRATORS = 80;
/** Root and this account may write, and the administrators of the Mac, who could become root anyway. */
async function isSafe(app: string): Promise<boolean> {
  const me = userInfo().uid;
  const parts = [app, join(app, 'Contents'), join(app, 'Contents', 'MacOS')];
  for (let at = dirname(app); at !== dirname(at); at = dirname(at)) parts.push(at);
  for (const path of parts) {
    const s = await lstat(path).catch(() => null);
    if (s === null || !s.isDirectory()) return false;
    if (s.uid !== 0 && s.uid !== me) return false;
    if ((s.mode & 0o002) !== 0) return false;
    if ((s.mode & 0o020) !== 0 && s.gid !== ADMINISTRATORS) return false;
  }
  return true;
}

export const macBrowserSystem: BrowserSystem = {
  async processesOf(profile, groups, known, scope) {
    const ps = await all();
    const family = familyOf(profile, ps, process.pid, groups, known, scope);
    return identified(family);
  },
  async footprint(pids) {
    if (pids.length === 0) return 0;
    const fast = await out('/usr/bin/footprint', ['-f', 'bytes', ...pids.map(String)]).catch(() => null);
    const sum = fast === null ? null : footprintOf(fast.text, pids);
    if (sum !== null) return sum;
    // One has ended meanwhile, or may not be read. This way always answers, and takes many seconds on a full Mac.
    const which = pids.flatMap((p) => ['-pid', String(p)]);
    return footprintIn((await out('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem', ...which])).text, pids);
  },
  async socketsOf(pids) {
    if (pids.length === 0) return [];
    const list = ['-nP', '-a', '-p', pids.join(',')];
    const [net, unix] = await Promise.all([
      out('/usr/sbin/lsof', [...list, '-i', '-F', 'pPnT']),
      out('/usr/sbin/lsof', [...list, '-U', '-F', 'pPn']),
    ]);
    return [...socketsIn(net.text, false), ...socketsIn(unix.text, true)];
  },
  async isGenuine(app) {
    // Without `--strict`: that refuses a genuine Chrome once Finder has put a label on the app (H8).
    const need = `=identifier "com.google.Chrome" and anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`;
    return (await out('/usr/bin/codesign', ['--verify', '-R', need, app])).code === 0;
  },
  isSafe,
  async version(app) {
    const plist = join(app, 'Contents', 'Info.plist');
    const said = await out('/usr/bin/plutil', [
      ...['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist],
    ]);
    return said.code === 0 ? said.text.trim() : '';
  },
  async boot() {
    const { code, text } = await out('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']);
    return code === 0 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text.trim())
      ? text.trim()
      : '';
  },
  async end(ps, signal, may = () => true) {
    if (ps.length === 0) return;
    // One answer of the kernel about all of them, and the signals right after it. Asking again for one that it does not
    // know would let the others grow old meanwhile. Whoever ends them looks again anyway.
    endMatching(ps, stillThere(ps, await kernelOf(ps.map((p) => p.pid))), signal, may);
  },
};

/**
 * Those of them that the kernel knows as the same ones, with the parent and the group that they have by now. `rows`: what it
 * says of each, in their order.
 */
export function stillThere(ps: readonly Proc[], rows: readonly unknown[]): Proc[] {
  return ps.flatMap((p, i) => {
    const row = rows[i];
    if (!Array.isArray(row)) return [];
    const [, pgid, ppid] = row as unknown[];
    const now = confirmed({ ...p, pgid: Number(pgid), ppid: Number(ppid) }, row);
    return now !== null && ps.some((x) => sameProcess(x, now)) ? [now] : [];
  });
}

export function endMatching(
  ps: readonly Proc[],
  now: readonly Proc[],
  signal: 'SIGTERM' | 'SIGKILL',
  may: () => boolean,
): void {
  for (const p of now) {
    if (!ps.some((x) => sameProcess(x, p))) continue;
    if (!may()) return;
    try {
      process.kill(p.pid, signal);
    } catch (e) {
      // It has ended since. Or its number is that of another account's process by now, which the Mac does not let us end.
      // The others still get theirs, and one that is there all the same is found at the next look.
      if (!['ESRCH', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
}
