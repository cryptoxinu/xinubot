import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
interface Proc {
  pid: number;
  parent: number;
  /** Processor time used so far, in seconds. */
  cpu: number;
  /** Megabytes in memory, shared pages counted again in each process. */
  resident: number;
  command: string;
}
export async function processes(): Promise<Proc[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,command='], { maxBuffer: 1 << 26 });
  return stdout.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.*)$/.exec(l);
    if (m === null) return [];
    const cpu = (m[4] ?? '').split(/[:-]/).reduce((sum, part) => sum * 60 + Number(part), 0);
    return [{ pid: Number(m[1]), parent: Number(m[2]), cpu, resident: Number(m[3]) / 1024, command: m[5] ?? '' }];
  });
}
export function treeOf(all: readonly Proc[], root: number): Proc[] {
  const of = all.filter((p) => p.pid === root);
  for (let i = 0; i < of.length; i++) of.push(...all.filter((p) => p.parent === of[i]?.pid));
  return of;
}
/** The physical footprint, in megabytes, which counts a shared page once. Only macOS has it. */
async function footprint(pids: readonly number[]): Promise<number | null> {
  if (process.platform !== 'darwin' || pids.length === 0) return null;
  const { stdout } = await run('top', ['-l', '1', '-stats', 'pid,mem'], { maxBuffer: 1 << 26 });
  let sum = 0;
  for (const l of stdout.split('\n')) {
    const m = /^(\d+)\*?\s+([\d.]+)([KMGB])/.exec(l.trim());
    if (m === null || !pids.includes(Number(m[1]))) continue;
    sum += Number(m[2]) * ({ B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[m[3] ?? 'M'] ?? 1);
  }
  return sum;
}
export interface Cost {
  /** Percent of one core over the time measured. */
  cpu: number;
  resident: number;
  footprint: number | null;
}
/** What these trees of processes cost while `during` runs, each under its name. */
export async function costOf(
  roots: Record<string, number>,
  during: () => Promise<unknown>,
): Promise<Record<string, Cost>> {
  const before = await processes();
  const began = performance.now();
  await during();
  const after = await processes();
  const seconds = (performance.now() - began) / 1000;
  const out: Record<string, Cost> = {};
  for (const [name, pid] of Object.entries(roots)) {
    // The server starts Chrome, so what belongs to another name is not counted twice.
    const others = Object.values(roots).filter((r) => r !== pid);
    const mine = treeOf(after, pid).filter((p) => !others.some((o) => o !== pid && treeOf(after, o).some((x) => x.pid === p.pid) && !treeOf(after, o).some((x) => x.pid === pid)));
    const cpu = mine.reduce((sum, p) => sum + p.cpu - (before.find((b) => b.pid === p.pid)?.cpu ?? 0), 0);
    out[name] = {
      cpu: (cpu / seconds) * 100,
      resident: mine.reduce((sum, p) => sum + p.resident, 0),
      footprint: await footprint(mine.map((p) => p.pid)),
    };
  }
  return out;
}
