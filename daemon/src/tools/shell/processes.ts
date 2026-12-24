import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** One process of this account. */
export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** Resident memory, in bytes. */
  memory: number;
  /** To the second, as the system prints it: with the id it names one process, also after the id was given again. */
  started: string;
}

const PS = '/bin/ps';
const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/;
const run = promisify(execFile);

/** The living processes of this account. */
export async function processes(): Promise<Proc[]> {
  const { stdout } = await run(PS, ['-axo', 'pid=,ppid=,pgid=,uid=,rss=,stat=,lstart='], {
    env: { LC_ALL: 'C', TZ: 'UTC' },
    maxBuffer: 16 * 1024 * 1024,
  });
  const uid = process.getuid?.();
  return stdout.split('\n').flatMap((line) => {
    const [, pid, ppid, pgid, owner, kb, state = '', started = ''] = LINE.exec(line) ?? [];
    // One that has ended and waits to be collected is gone.
    if (Number(owner) !== uid || state.startsWith('Z')) return [];
    const ids = { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid) };
    return [{ ...ids, memory: Number(kb) * 1024, started }];
  });
}

export const startOf = (p: Pick<Proc, 'started'>): number => Date.parse(`${p.started} UTC`);

/** Ends exactly this process: one that has got the same id since is another program and is left alone. */
export function endExactly(known: Pick<Proc, 'pid' | 'started'>, now: readonly Proc[]): boolean {
  if (!now.some((p) => p.pid === known.pid && p.started === known.started)) return false;
  try {
    process.kill(known.pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}
