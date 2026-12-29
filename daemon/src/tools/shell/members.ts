/** One process of this account. */
export interface Proc {
  pid: number;
  ppid: number;
  /** As the system shows it. The program chooses it. */
  name: string;
  /** To the microsecond. With the id it names one process, also after the id was given again. */
  started: string;
  /** Resident memory, in bytes. */
  memory: number;
  /** Processor time so far, in milliseconds. */
  cpu: number;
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

const MARK = /^xinu\.job\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Any other name could be one that programs of the owner are allowed too, so nothing is ended by it. */
export const isMark = (name: unknown): name is string => typeof name === 'string' && MARK.test(name);

/** The answers of the system: it gives the second one also for a process that is not there. */
const [ALLOWED, DENIED] = [0, 1];
/**
 * Whether a process has the mark. It is allowed its own name and, unlike a program without a sandbox, not a second one.
 * The own name is asked again at the end, so that one that is gone or a system that fails by then says no as well.
 * Anything but these three answers means that it is somebody else's.
 */
export function isMember(ask: (name: 'own' | 'other') => number): boolean {
  try {
    return ask('own') === ALLOWED && ask('other') === DENIED && ask('own') === ALLOWED;
  } catch {
    return false;
  }
}

export const membersOf = (s: System): Proc[] =>
  s.ids().flatMap((pid) => (s.belongs(pid) ? (s.now(pid) ?? []) : []));

/** What these use now. One whose id belongs to another process by now is left out. */
export const membersAgain = (s: Pick<System, 'now'>, seen: readonly Proc[]): Proc[] =>
  seen.flatMap((p) => {
    const now = s.now(p.pid);
    return now?.started === p.started ? [now] : [];
  });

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
