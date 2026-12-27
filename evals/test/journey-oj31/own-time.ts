import { performance } from 'node:perf_hooks';

/**
 * How many seconds a piece of work took by itself: what this process has computed, and what it has waited for, such as a
 * timer, the disk or a socket. The time in which a busy computer gave the processor to others is in neither, so the same
 * limit holds on a slow runner and on a Mac.
 */
export async function ownSeconds<T>(work: () => Promise<T>): Promise<{ done: T; seconds: number }> {
  const [cpu, loop] = [process.cpuUsage(), performance.eventLoopUtilization()];
  const done = await work();
  const { user, system } = process.cpuUsage(cpu);
  const { idle } = performance.eventLoopUtilization(loop);
  return { done, seconds: (user + system) / 1e6 + idle / 1e3 };
}
