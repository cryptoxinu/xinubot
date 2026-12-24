import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export async function sh(file: string, args: string[]): Promise<string> {
  // lsof ends with 1 when a process has nothing to list.
  return run(file, args, { maxBuffer: 64 << 20 }).then(
    (r) => r.stdout,
    (e: { stdout?: string; code?: number }) => {
      if (typeof e.code === 'number' && e.stdout !== undefined) return e.stdout;
      throw e;
    },
  );
}
export const succeeds = (file: string, args: string[]): Promise<boolean> =>
  run(file, args).then(
    () => true,
    () => false,
  );
export const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

export interface Proc {
  pid: number;
  ppid: number;
  rssMb: number;
  command: string;
}
/** Every process of the Chrome that owns this profile folder: children of the browser, and any that names the folder. */
export async function processesOf(profile: string): Promise<Proc[]> {
  const all: Proc[] = [];
  for (const line of (await sh('/bin/ps', ['-axww', '-o', 'pid=,ppid=,rss=,command='])).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) all.push({ pid: +m[1]!, ppid: +m[2]!, rssMb: +m[3]! / 1024, command: m[4]! });
  }
  // The profile's path ends at a space, so `/p/work` never matches `/p/work2`.
  const mine = new Set(all.filter((p) => p.pid !== process.pid && `${p.command} `.includes(`${profile} `)).map((p) => p.pid));
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all)
      if (!mine.has(p.pid) && mine.has(p.ppid)) {
        mine.add(p.pid);
        grew = true;
      }
  }
  return all.filter((p) => mine.has(p.pid));
}
export const browserProcess = (ps: Proc[]): Proc | undefined => ps.find((p) => !p.command.includes('--type=') && !p.command.includes('crashpad'));

/** What the system charges to each process, compressed and swapped pages included. `rss` misses those. */
export async function footprintMb(pids: number[]): Promise<number> {
  return [...(await footprints(pids)).values()].reduce((a, b) => a + b, 0);
}
export async function footprints(pids: number[]): Promise<Map<number, number>> {
  const each = new Map<number, number>();
  if (pids.length === 0) return each;
  const out = await sh('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem', ...pids.flatMap((p) => ['-pid', String(p)])]);
  for (const line of out.split('\n')) {
    const m = /^(\d+)\*?\s+([\d.]+)([BKMG])/.exec(line);
    if (m && pids.includes(+m[1]!)) each.set(+m[1]!, +m[2]! * { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[m[3] as 'B' | 'K' | 'M' | 'G']);
  }
  return each;
}

export interface Host {
  at: string;
  locked: boolean;
  lockedForMin: number | null;
  lidClosed: boolean | null;
  load1: number;
  pressure: number;
  swapMb: number;
  freeGb: number;
}
export async function host(): Promise<Host> {
  const [users, lid, ctl, df] = await Promise.all([
    sh('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a']),
    sh('/usr/sbin/ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '1']),
    sh('/usr/sbin/sysctl', ['-n', 'vm.loadavg', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
    sh('/bin/df', ['-g', '/System/Volumes/Data']),
  ]);
  const since = /CGSSessionScreenLockedTime<\/key>\s*<integer>(\d+)/.exec(users);
  const [load = '', pressure = '', swap = ''] = ctl.split('\n');
  return {
    at: new Date().toISOString(),
    locked: /CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(users),
    lockedForMin: since ? Math.round((Date.now() / 1000 - +since[1]!) / 60) : null,
    lidClosed: /"AppleClamshellState" = Yes/.test(lid) ? true : /"AppleClamshellState" = No/.test(lid) ? false : null,
    load1: +(/[\d.]+/.exec(load)?.[0] ?? NaN),
    pressure: +pressure,
    swapMb: +(/used = ([\d.]+)M/.exec(swap)?.[1] ?? NaN),
    freeGb: +(df.split('\n')[1]?.trim().split(/\s+/)[3] ?? NaN),
  };
}

export interface Limits {
  chromeMb: number;
  freeGb: number;
  swapGrowthMb: number;
}
export function reasonToStop(first: Host, now: Host, chromeMb: number, l: Limits): string | null {
  if (now.pressure !== 1) return `memory pressure level ${now.pressure}`;
  if (now.swapMb - first.swapMb > l.swapGrowthMb) return `swap grew by ${Math.round(now.swapMb - first.swapMb)} MB`;
  if (now.freeGb < l.freeGb) return `${now.freeGb} GB of disk free`;
  if (chromeMb > l.chromeMb) return `this Chrome uses ${Math.round(chromeMb)} MB`;
  return null;
}

export const median = (v: number[]): number => at(v, 0.5);
export const p95 = (v: number[]): number => at(v, 0.95);
function at(v: number[], q: number): number {
  const s = [...v].sort((a, b) => a - b);
  return Math.round((s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] ?? NaN) * 10) / 10;
}
