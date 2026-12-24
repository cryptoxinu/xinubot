/** One process of this account. */
export interface Proc {
  pid: number;
  ppid: number;
  /** To the microsecond. With the id it names one process, also after the id was given again. */
  started: string;
  /** Resident memory, in bytes. */
  memory: number;
}

/** What the keeper tells the daemon: how many processes the account has, and which are the job's. */
export interface Answer {
  all: number;
  members: Proc[];
}

/** What the clean-up asks of the Mac. A test gives an invented one, so that no test of a decision ends anything. */
export interface System {
  /** The ids of all processes of this account. */
  ids(): number[];
  /** The living process that has this id at this moment. */
  now(pid: number): Proc | null;
  /** Whether the process is in the sandbox of this job. Nothing that it does can change the answer. */
  belongs(pid: number): boolean;
  signal(pid: number, name: Signal): void;
  ms(): number;
  pause(ms: number): void;
}
export type Signal = 'SIGTERM' | 'SIGSTOP' | 'SIGKILL';

export const membersOf = (s: System): Proc[] =>
  s.ids().flatMap((pid) => (s.belongs(pid) ? (s.now(pid) ?? []) : []));

/**
 * The one place that signals anything. The id must still belong to the process that was seen, by its start, and that
 * process to the job; both are asked again right before. Anything else is somebody else's and is left alone.
 */
export function signalMember(s: System, seen: Proc, name: Signal): boolean {
  if (seen.pid <= 1 || !s.belongs(seen.pid) || s.now(seen.pid)?.started !== seen.started) return false;
  s.signal(seen.pid, name);
  return true;
}

/**
 * Ends the whole job and answers what is still there. A process that is halted starts no other, so each is halted as
 * soon as it is found, and all are ended after that. Only two looks in a row that find nothing count.
 */
export function sweep(s: System, mostMs: number): Proc[] {
  const until = s.ms() + mostMs;
  let empty = 0;
  for (;;) {
    const found: Proc[] = [];
    for (const pid of s.ids()) {
      const p = s.belongs(pid) ? s.now(pid) : null;
      if (p === null) continue;
      signalMember(s, p, 'SIGSTOP');
      found.push(p);
    }
    empty = found.length === 0 ? empty + 1 : 0;
    if (empty === 2) return [];
    for (const p of found) signalMember(s, p, 'SIGKILL');
    if (s.ms() >= until) return membersOf(s);
    s.pause(empty === 0 ? 1 : 5);
  }
}
