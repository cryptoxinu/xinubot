/**
 * Loaded before a daemon under test: says on its error stream how long its main thread was away in one go. `longestMs`
 * is by the clock, so a busy computer lengthens it; `workMs` is what the thread itself computed between two turns.
 */
import { isMainThread } from 'node:worker_threads';

const EVERY_MS = 5;
const TOLD_MS = 200;

if (isMainThread) {
  const cpu = (): number => {
    const { user, system } = process.threadCpuUsage();
    return (user + system) / 1000;
  };
  let [at, used, told, longestMs, workMs] = [performance.now(), cpu(), performance.now(), 0, 0];
  setInterval(() => {
    const [now, usedNow] = [performance.now(), cpu()];
    longestMs = Math.max(longestMs, now - at - EVERY_MS);
    workMs = Math.max(workMs, usedNow - used);
    [at, used] = [now, usedNow];
    if (now - told < TOLD_MS) return;
    const line = { event: 'loop', longestMs: Math.round(longestMs), workMs: Math.round(workMs) };
    process.stderr.write(`${JSON.stringify(line)}\n`);
    [told, longestMs, workMs] = [now, 0, 0];
  }, EVERY_MS).unref();
}
