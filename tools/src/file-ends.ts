import { execFileSync } from 'node:child_process';
import type { TestEvent } from 'node:test/reporters';

/** The variable in which `run-tests.ts` says how long one file may take, in milliseconds. */
export const FILE_MS = 'XINU_TEST_FILE_MS';

interface Running {
  timer: NodeJS.Timeout;
  /** The tests of the file that have begun and not ended. */
  at: string[];
  /** A file that computes without a pause cannot say what it is at. */
  hasSpoken: boolean;
}

/**
 * Ends a test file that does not end by itself. Node has no limit for a whole file: one whose tests have passed and that
 * left a socket open runs until somebody stops the whole run, and nobody names it. It is told from outside, so a file
 * that never lets its own timers run is ended too.
 */
export function endsFiles(limit: number): (e: TestEvent) => void {
  const running = new Map<string, Running>();
  return ({ type, data }) => {
    if (type !== 'test:dequeue' && type !== 'test:complete') return;
    const { name, file = '' } = data;
    // The entry of a whole file has no `entryFile`; a test has one, also when another file declares it.
    const { entryFile } = data as { entryFile?: string };
    if (entryFile !== undefined) {
      const of = running.get(entryFile);
      if (of === undefined) return;
      of.hasSpoken = true;
      if (type === 'test:dequeue') of.at.push(name);
      else if (of.at.includes(name)) of.at.splice(of.at.lastIndexOf(name), 1);
    } else if (type === 'test:dequeue') {
      const of: Running = { at: [], hasSpoken: false, timer: setTimeout(() => end(name, of, limit), limit) };
      running.set(file, of);
    } else {
      clearTimeout(running.get(file)?.timer);
      running.delete(file);
    }
  };
}

function end(name: string, { at, hasSpoken }: Running, ms: number): void {
  const what = !hasSpoken
    ? 'It has said nothing of any test, so it still loads or never pauses'
    : at.length === 0
      ? 'Its tests have ended, and something is still open'
      : `It was at ${at.map((a) => JSON.stringify(a)).join(', ')}`;
  console.error(`${name} did not end in ${ms / 1000} seconds. ${what}. Ended with it:`);
  for (const { pid, command } of processesOf(name)) {
    console.error(`  ${pid} ${command.slice(-160)}`);
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It has ended by itself since it was listed.
    }
  }
}

interface Process {
  pid: number;
  parent: number;
  command: string;
}
/** The process of a test file, which is a child of this one, with all that it has started. */
function processesOf(file: string): Process[] {
  const list = execFileSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'args='], {
    ...{ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  });
  const all = list.split('\n').flatMap((line): Process[] => {
    const [, pid, parent, command = ''] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    return pid === undefined ? [] : [{ pid: Number(pid), parent: Number(parent), command }];
  });
  const found = all.filter((p) => p.parent === process.pid && p.command.endsWith(file));
  // The list grows while it is gone through, so the children of the children are in it too.
  for (const p of found) found.push(...all.filter((c) => c.parent === p.pid));
  return found;
}
