/**
 * These open hundreds of connections or measure a time, so they run after all others and one after another. Side by side
 * they take the ports and the processor from each other, and then a slow computer looks like a fault.
 */
export const ALONE = /\/(flood|load|port|reconnect|stream)\.test\.ts$/;
/** How many of the others run at once on a hosted computer. A file that runs alone holds up as many. */
const AT_ONCE = 3;

/** What a file takes that is not in the list below: the mean of all those. */
const USUAL = 4;
/**
 * The files that take 20 seconds or more on a hosted computer: means of three runs of Dec 25. They only decide which part
 * a file goes to. One that is missing, old or wrong makes a part slower, and leaves no file out.
 */
const SLOW: Readonly<Record<string, number>> = {
  'cli/test/cli/commands.test.ts': 44,
  'daemon/test/backup/bounded.test.ts': 50,
  'daemon/test/backup/crash.test.ts': 63,
  'daemon/test/backup/damage-daemon.test.ts': 52,
  'daemon/test/backup/damage.test.ts': 54,
  'daemon/test/backup/destination.test.ts': 134,
  'daemon/test/backup/unreadable.test.ts': 58,
  'daemon/test/delegation/cancel.test.ts': 48,
  'daemon/test/delegation/reentry.test.ts': 92,
  'daemon/test/delegation/week.test.ts': 139,
  'daemon/test/engine/recovery.test.ts': 78,
  'daemon/test/engine/stop.test.ts': 36,
  'daemon/test/house/load.test.ts': 108,
  'daemon/test/house/matter.test.ts': 52,
  'daemon/test/house/routes.test.ts': 49,
  'daemon/test/house/sleep.test.ts': 47,
  'daemon/test/isolation/life.test.ts': 32,
  'daemon/test/isolation/planted.test.ts': 85,
  'daemon/test/kept/kept.test.ts': 36,
  'daemon/test/memory/ending.test.ts': 146,
  'daemon/test/memory/later.test.ts': 20,
  'daemon/test/policy/corpus-tasks-more.test.ts': 27,
  'daemon/test/policy/corpus-tasks.test.ts': 28,
  'daemon/test/policy/corpus.test.ts': 69,
  'daemon/test/policy/daemon.test.ts': 25,
  'daemon/test/restore/crash.test.ts': 99,
  'daemon/test/restore/daemon.test.ts': 20,
  'daemon/test/restore/purge-daemon.test.ts': 32,
  'daemon/test/runtime/crash.test.ts': 126,
  'daemon/test/runtime/labels.test.ts': 48,
  'daemon/test/runtime/models.test.ts': 23,
  'daemon/test/runtime/policy.test.ts': 28,
  'daemon/test/runtime/steer.test.ts': 22,
  'daemon/test/tasks/beside.test.ts': 23,
  'daemon/test/tasks/journey.test.ts': 22,
  'daemon/test/tasks/pick.test.ts': 29,
  'daemon/test/tools/kept-daemon.test.ts': 98,
  'daemon/test/tools/kept.test.ts': 20,
  'daemon/test/vault/canary.test.ts': 25,
  'daemon/test/vault/order.test.ts': 20,
  'daemon/test/views/schema.test.ts': 40,
  'evals/test/composition/fault-each-step.test.ts': 168,
  'evals/test/composition/modules.test.ts': 56,
  'evals/test/composition/pause.test.ts': 35,
  'evals/test/composition/races.test.ts': 29,
  'evals/test/idle/load.test.ts': 32,
  'evals/test/journey-s10/away.test.ts': 38,
  'evals/test/memory/figures.test.ts': 48,
  'evals/test/models/probe.test.ts': 20,
  'evals/test/runner/can-fail.test.ts': 120,
  'evals/test/runner/results.test.ts': 56,
  'evals/test/tasks/web.test.ts': 26,
  'tools/test/hook/hook.test.ts': 44,
  'tools/test/secrets/secrets.test.ts': 21,
};

const weight = (file: string): number => (SLOW[file] ?? USUAL) * (ALONE.test(file) ? AT_ONCE : 1);

/**
 * The files of one part, so that several computers share the work: `2/4` is the second of four. The longest file goes
 * first, each to the part that has least to do, so every file is in one part and no part is empty before another has two.
 */
export function partOf(files: readonly string[], part: string): string[] {
  const [, at = 0, of = 0] = (/^(\d{1,2})\/(\d{1,2})$/.exec(part) ?? []).map(Number);
  if (at < 1 || at > of) throw new Error('not a valid part, such as 2/4');
  const parts = Array.from({ length: of }, (): { files: string[]; weight: number } => ({
    files: [],
    weight: 0,
  }));
  // By name where the time is the same, so that every computer divides them alike.
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1))) {
    const next = parts.reduce((least, p) => (p.weight < least.weight ? p : least));
    next.files.push(file);
    next.weight += weight(file);
  }
  const some = parts[at - 1]?.files ?? [];
  if (some.length === 0) throw new Error(`part ${part} has no test`);
  return some.sort();
}
