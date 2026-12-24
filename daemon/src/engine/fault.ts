/**
 * Named places where a test stops the process, holds one caller or makes a part fail. Every call and every name stands
 * in a statement with the label `FAULT`, which a release build leaves out, so that a release holds neither.
 */
const names = new Set<string>();
const seen = new Map<string, number>();
type Watcher = (point: string) => Promise<void> | void;
const watch: { now: Watcher | null } = { now: null };

/** The points of a lane, in groups that `fault` checks against, so that no list and no call drift apart. */
export function defineFaultPoints(lane: string, points: readonly string[]): void {
  for (const p of points) names.add(p);
  seen.set(lane, 0);
}
export const faultPoints = (): string[] => [...names].sort();

/** For tests in one process: is told of each point, and holds a caller of `faultAt` until its promise settles. */
export function watchFaults(fn: Watcher | null): void {
  watch.now = fn;
}

/** Kills the process without warning when `XINU_FAULT=<point>:<count>` names this point for the count-th time. */
export function fault(point: string): void {
  if (!names.has(point)) throw new Error(`no fault point has the name ${point}`);
  const [wanted, count] = (process.env['XINU_FAULT'] ?? '').split(':');
  if (wanted === point || wanted === '*') {
    const times = (seen.get(wanted) ?? 0) + 1;
    seen.set(wanted, times);
    if (times === Number(count)) {
      process.kill(process.pid, 'SIGKILL');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
  }
  void watch.now?.(point);
}

/** The same where the caller can wait: `race` holds it here. */
export async function faultAt(point: string): Promise<void> {
  const told = watch.now;
  watch.now = null;
  try {
    fault(point);
  } finally {
    watch.now = told;
  }
  await told?.(point);
}

/** Throws when `XINU_FAULT_FAIL` names this part of a transaction. */
export function failPart(part: string): void {
  if (process.env['XINU_FAULT_FAIL'] === part) throw new Error(`the part ${part} fails on purpose`);
}
