import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** What a process has used of a processor, in milliseconds, and what it holds, in megabytes. */
export function usageOf(pid: number): { cpu: number; rss: number } {
  if (process.platform === 'linux') {
    // Of 100 ticks a second, after the name of the program, which can hold anything.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? [];
    const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
    return { cpu: (Number(stat[11]) + Number(stat[12])) * 10, rss: Number(rss) / 1024 };
  }
  const out = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  const [rss = '', time = ''] = out.split(/\s+/);
  const [minutes = 0, seconds = 0] = time.split(':').map(Number);
  return { cpu: (minutes * 60 + seconds) * 1000, rss: Number(rss) / 1024 };
}
