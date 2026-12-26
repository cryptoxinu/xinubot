/**
 * These open hundreds of connections, start a Chrome or measure a time, so they run after all others and one after
 * another. Side by side they take the ports and the processor from each other, and then a slow computer looks like a
 * fault.
 */
export const ALONE = /(?:\/(?:flood|load|port|reconnect|stream)|\.chrome)\.test\.ts$/;
/** How many of the others run at once on a hosted computer. A file that runs alone holds up as many. */
const AT_ONCE = 3;

/** What a file takes that is not in the list below: the mean of all those. */
const USUAL = 4;
/** From this many seconds on a file has its own line in the list. */
const LISTED = 20;
/**
 * The files that take that long on a hosted computer: means of two or three runs of Dec 25. They only decide which part a file
 * goes to. One that is missing, old or wrong makes a part slower, and leaves no file out; the run on GitHub names it.
 */
const SLOW: Readonly<Record<string, number>> = {
  'cli/test/cli/commands.test.ts': 39,
  'daemon/test/backup/bounded.test.ts': 57,
  'daemon/test/backup/crash.test.ts': 69,
  'daemon/test/backup/damage-daemon.test.ts': 46,
  'daemon/test/backup/damage.test.ts': 90,
  'daemon/test/backup/destination.test.ts': 44,
  'daemon/test/backup/unreadable.test.ts': 50,
  'daemon/test/delegation/cancel.test.ts': 44,
  'daemon/test/delegation/reentry.test.ts': 98,
  'daemon/test/delegation/week.test.ts': 159,
  'daemon/test/engine/recovery.test.ts': 81,
  'daemon/test/engine/waits.test.ts': 26,
  'daemon/test/guide/guide.test.ts': 40,
  'daemon/test/guide/migration.test.ts': 60,
  'daemon/test/guide/route.test.ts': 30,
  'daemon/test/house/load.test.ts': 107,
  'daemon/test/house/matter.test.ts': 58,
  'daemon/test/house/routes.test.ts': 38,
  'daemon/test/house/sleep.test.ts': 53,
  'daemon/test/isolation/life.test.ts': 24,
  'daemon/test/isolation/planted.test.ts': 90,
  'daemon/test/kept/kept.test.ts': 36,
  'daemon/test/kept/ways.test.ts': 60,
  'daemon/test/legs/kills.test.ts': 65,
  'daemon/test/mail/accounts.test.ts': 35,
  'daemon/test/mail/change.test.ts': 41,
  'daemon/test/mail/codes.test.ts': 24,
  'daemon/test/mail/contract.test.ts': 23,
  'daemon/test/mail/imap.test.ts': 21,
  'daemon/test/mail/send-daemon.test.ts': 36,
  'daemon/test/mail/send.test.ts': 44,
  'daemon/test/mcp/sign-in.test.ts': 23,
  'daemon/test/memory/ending.test.ts': 57,
  'daemon/test/memory/later.test.ts': 29,
  'daemon/test/outbound/daemon.test.ts': 21,
  'daemon/test/policy/corpus-tasks-more.test.ts': 25,
  'daemon/test/policy/corpus-tasks.test.ts': 21,
  'daemon/test/policy/corpus.test.ts': 64,
  'daemon/test/policy/daemon.test.ts': 27,
  'daemon/test/restore/crash.test.ts': 213,
  'daemon/test/restore/daemon.test.ts': 29,
  'daemon/test/restore/light.test.ts': 21,
  'daemon/test/restore/purge-daemon.test.ts': 29,
  'daemon/test/restore/rows.test.ts': 28,
  'daemon/test/runtime/claude-plan/whole-daemon.test.ts': 40,
  'daemon/test/runtime/cost.test.ts': 55,
  'daemon/test/runtime/crash.test.ts': 161,
  'daemon/test/runtime/history.test.ts': 30,
  'daemon/test/runtime/models.test.ts': 32,
  'daemon/test/runtime/policy.test.ts': 26,
  'daemon/test/runtime/steer.test.ts': 22,
  'daemon/test/runtime/waits.test.ts': 26,
  'daemon/test/tools/kept-daemon.test.ts': 79,
  'daemon/test/update/after-back.test.ts': 32,
  'daemon/test/update/again.test.ts': 44,
  'daemon/test/update/apart.test.ts': 26,
  'daemon/test/update/back-signed.test.ts': 42,
  'daemon/test/update/power.test.ts': 198,
  'daemon/test/update/rescue.test.ts': 62,
  'daemon/test/update/trial.test.ts': 101,
  'daemon/test/vault/canary.test.ts': 38,
  'daemon/test/vault/order.test.ts': 26,
  'daemon/test/views/schema.test.ts': 38,
  'evals/test/composition/answers.test.ts': 20,
  'evals/test/composition/fault-each-step.test.ts': 138,
  'evals/test/composition/modules.test.ts': 52,
  'evals/test/composition/pause.test.ts': 27,
  'evals/test/composition/races.test.ts': 30,
  'evals/test/idle/load.test.ts': 31,
  'evals/test/journey-s10/away.test.ts': 73,
  'evals/test/memory/figures.test.ts': 57,
  'evals/test/runner/can-fail.test.ts': 117,
  'evals/test/runner/results.test.ts': 71,
  'tools/test/hook/hook.test.ts': 27,
  'tools/test/runner/runner.test.ts': 23,
};

/** What this run shows to be missing in the list or far from the truth: a line for each such file, as it should stand there. */
export function outdated(seconds: ReadonlyMap<string, number>): string[] {
  const lines = [...seconds].flatMap(([file, took]) => {
    const listed = SLOW[file];
    const isRight =
      listed === undefined ? took < LISTED : Math.abs(took - listed) <= Math.max(LISTED, listed / 2);
    return isRight ? [] : [`'${file}': ${Math.round(took)}, // ${listed ?? 'not listed'}`];
  });
  return lines.sort();
}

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
