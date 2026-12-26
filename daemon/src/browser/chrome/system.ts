import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';

export interface Proc {
  pid: number;
  ppid: number;
  /** The group it is in, named by the process that began it. */
  pgid: number;
  /** When it began, to the second. With the id it names one process. */
  startedAt: number;
  command: string;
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
  processesOf(profile: string, groups?: ReadonlySet<number>): Promise<Proc[]>;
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
    const o = { maxBuffer: 64 << 20, timeout: ANSWER_MS, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' } };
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
  const ps = code === 0 ? processesIn(text) : [];
  // This program is in every whole answer.
  if (!ps.some((p) => p.pid === process.pid)) throw new Error('/bin/ps gave no whole answer');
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
    const startedAt = Date.parse(at) / 1000;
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
): Proc[] {
  // The path ends at a space, so `…/work` is not taken for `…/work2` or for `…/work/acc_1`.
  const names = (p: Proc): boolean => `${p.command} `.includes(`=${profile} `);
  const mine = new Set(
    ps.filter((p) => p.pid !== self && (names(p) || groups.has(p.pgid))).map((p) => p.pid),
  );
  for (let before = -1; before !== mine.size;) {
    before = mine.size;
    for (const p of ps) if (p.pid !== self && mine.has(p.ppid)) mine.add(p.pid);
  }
  return ps.filter((p) => mine.has(p.pid));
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
  processesOf: async (profile, groups) => familyOf(profile, await all(), process.pid, groups),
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
  boot: async () => (await out('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'])).text.trim(),
  async end(ps, signal, may = () => true) {
    const now = new Map((await all()).map((p) => [p.pid, p.startedAt]));
    for (const p of ps.filter((x) => now.get(x.pid) === x.startedAt)) {
      if (!may()) return;
      try {
        process.kill(p.pid, signal);
      } catch {
        // It ended by itself in this moment.
      }
    }
  },
};
