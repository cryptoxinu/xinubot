/**
 * These open hundreds of connections, start a Chrome or measure a time, so they run after all others and one after
 * another. Side by side they take the ports and the processor from each other, and then a slow computer looks like a
 * fault.
 */
export const ALONE = /(?:\/(?:flood|load|port|reconnect|stream)|\.chrome)\.test\.ts$/;
/** An area with this end takes minutes. It runs when it is asked for by name, and not among all the others. */
export const LONG = /^[^/]+\/test\/[^/]+-long\//;
/** How many of the others run at once on a hosted computer. A file that runs alone holds up as many. */
const AT_ONCE = 3;

/** What a file takes that is not in the list below: the mean of all those. */
const USUAL = 4;
/** From this many seconds on a file has its own line in the list. */
const LISTED = 20;
/**
 * The files that take that long on a hosted computer: the times of a whole run of Dec 26. They only decide which part a file
 * goes to. One that is missing, old or wrong makes a part slower, and leaves no file out; the run on GitHub names it.
 */
const SLOW: Readonly<Record<string, number>> = {
  'cli/test/cli/built.test.ts': 21,
  'cli/test/cli/commands.test.ts': 39,
  'daemon/test/attention/less.test.ts': 25,
  'daemon/test/backup/bounded.test.ts': 87,
  'daemon/test/backup/clock-daemon.test.ts': 29,
  'daemon/test/backup/crash.test.ts': 69,
  'daemon/test/backup/damage-daemon.test.ts': 110,
  'daemon/test/backup/damage.test.ts': 90,
  'daemon/test/backup/destination.test.ts': 44,
  'daemon/test/backup/jobs.test.ts': 26,
  'daemon/test/backup/unreadable.test.ts': 50,
  'daemon/test/bots/designer-kills.test.ts': 103,
  'daemon/test/connectors-shared/positions.test.ts': 32,
  'daemon/test/delegation/cancel.test.ts': 44,
  'daemon/test/delegation/daemon-kills.test.ts': 21,
  'daemon/test/delegation/heard.test.ts': 22,
  'daemon/test/delegation/kept-back.test.ts': 23,
  'daemon/test/delegation/ordered.test.ts': 20,
  'daemon/test/delegation/reentry.test.ts': 153,
  'daemon/test/delegation/sensitive.test.ts': 39,
  'daemon/test/delegation/stopped.test.ts': 25,
  'daemon/test/delegation/week.test.ts': 159,
  'daemon/test/documents/edit-access.test.ts': 47,
  'daemon/test/documents/edit-crash.test.ts': 52,
  'daemon/test/documents/edit-publish.test.ts': 85,
  'daemon/test/documents/edit-tools.test.ts': 123,
  'daemon/test/documents/index.test.ts': 38,
  'daemon/test/documents/online-copy.test.ts': 42,
  'daemon/test/documents/online-edit.test.ts': 73,
  'daemon/test/documents/online-excel.test.ts': 215,
  'daemon/test/documents/online-killed.test.ts': 58,
  'daemon/test/documents/online-rows.test.ts': 81,
  'daemon/test/documents/signed-pages.test.ts': 35,
  'daemon/test/documents/tools.test.ts': 25,
  'daemon/test/engine/recovery.test.ts': 81,
  'daemon/test/engine/stop-edges.test.ts': 61,
  'daemon/test/engine/stop.test.ts': 30,
  'daemon/test/engine/waits.test.ts': 26,
  'daemon/test/file-jobs/jobs.test.ts': 280,
  'daemon/test/gateway/pairing.test.ts': 21,
  'daemon/test/gateway/sync.test.ts': 48,
  'daemon/test/gateway/who-answers.test.ts': 22,
  'daemon/test/guide/guide.test.ts': 142,
  'daemon/test/guide/migration.test.ts': 150,
  'daemon/test/guide/route.test.ts': 200,
  'daemon/test/helper/process.test.ts': 23,
  'daemon/test/house/daemon.test.ts': 22,
  'daemon/test/house/load.test.ts': 107,
  'daemon/test/house/matter.test.ts': 58,
  'daemon/test/house/own-ends.test.ts': 23,
  'daemon/test/house/routes.test.ts': 89,
  'daemon/test/house/sleep.test.ts': 53,
  'daemon/test/house/thread.test.ts': 46,
  'daemon/test/isolation/apart.test.ts': 72,
  'daemon/test/isolation/life.test.ts': 202,
  'daemon/test/isolation/planted.test.ts': 90,
  'daemon/test/kept/kept.test.ts': 90,
  'daemon/test/kept/today.test.ts': 60,
  'daemon/test/kept/ways.test.ts': 150,
  'daemon/test/ledger/kill.test.ts': 25,
  'daemon/test/legs/kills.test.ts': 173,
  'daemon/test/legs/stops.test.ts': 27,
  'daemon/test/mail/accounts.test.ts': 35,
  'daemon/test/mail/codes.test.ts': 24,
  'daemon/test/mail/contract.test.ts': 50,
  'daemon/test/mail/drafting.test.ts': 21,
  'daemon/test/mail/imap.test.ts': 21,
  'daemon/test/mail/send-daemon.test.ts': 71,
  'daemon/test/mail/send.test.ts': 44,
  'daemon/test/mcp/effects.test.ts': 25,
  'daemon/test/mcp/sign-in.test.ts': 23,
  'daemon/test/memory/daemon.test.ts': 34,
  'daemon/test/memory/ending.test.ts': 57,
  'daemon/test/memory/later.test.ts': 29,
  'daemon/test/memory/purge-places.test.ts': 23,
  'daemon/test/memory/purge.test.ts': 41,
  'daemon/test/model-control/crash.test.ts': 23,
  'daemon/test/models/contract.test.ts': 45,
  'daemon/test/models/money.test.ts': 24,
  'daemon/test/money/daemon.test.ts': 23,
  'daemon/test/money/pairs.test.ts': 26,
  'daemon/test/outbound/daemon.test.ts': 21,
  'daemon/test/outbound/unknown.test.ts': 24,
  'daemon/test/policy/corpus-mail.test.ts': 34,
  'daemon/test/policy/corpus-tasks-more.test.ts': 69,
  'daemon/test/policy/corpus-tasks.test.ts': 21,
  'daemon/test/policy/corpus.test.ts': 190,
  'daemon/test/policy/daemon.test.ts': 27,
  'daemon/test/policy/free.test.ts': 22,
  'daemon/test/push/daemon.test.ts': 29,
  'daemon/test/push/held.test.ts': 64,
  'daemon/test/restore/acknowledged.test.ts': 41,
  'daemon/test/restore/crash.test.ts': 213,
  'daemon/test/restore/daemon.test.ts': 71,
  'daemon/test/restore/light.test.ts': 21,
  'daemon/test/restore/purge-daemon.test.ts': 29,
  'daemon/test/restore/rows.test.ts': 28,
  'daemon/test/retention/kill.test.ts': 23,
  'daemon/test/runtime/claude-plan/whole-daemon.test.ts': 40,
  'daemon/test/runtime/codex-plan/whole-daemon.test.ts': 20,
  'daemon/test/runtime/cost.test.ts': 55,
  'daemon/test/runtime/crash.test.ts': 161,
  'daemon/test/runtime/history.test.ts': 30,
  'daemon/test/runtime/labels.test.ts': 69,
  'daemon/test/runtime/models.test.ts': 32,
  'daemon/test/runtime/policy.test.ts': 26,
  'daemon/test/runtime/steer.test.ts': 22,
  'daemon/test/runtime/waits.test.ts': 26,
  'daemon/test/scheduler/convert-offer.test.ts': 113,
  'daemon/test/scheduler/daemon.test.ts': 51,
  'daemon/test/scheduler/loop.test.ts': 27,
  'daemon/test/scheduler/quiet-days.test.ts': 25,
  'daemon/test/scheduler/reminder-form.test.ts': 32,
  'daemon/test/scheduler/reminders.test.ts': 33,
  'daemon/test/sheet-links/daemon.test.ts': 49,
  'daemon/test/skills/daemon.test.ts': 23,
  'daemon/test/skills/learn.test.ts': 137,
  'daemon/test/tasks/kill.test.ts': 41,
  'daemon/test/tasks/outside.test.ts': 23,
  'daemon/test/tasks/pick.test.ts': 32,
  'daemon/test/tools/full-access-files.test.ts': 26,
  'daemon/test/tools/kept-daemon.test.ts': 79,
  'daemon/test/tools/kept.test.ts': 46,
  'daemon/test/trackers/fill.test.ts': 24,
  'daemon/test/triggers/cursor.test.ts': 24,
  'daemon/test/triggers/daemon.test.ts': 26,
  'daemon/test/triggers/sources.test.ts': 23,
  'daemon/test/triggers/webhook-daemon.test.ts': 27,
  'daemon/test/update/after-back.test.ts': 45,
  'daemon/test/update/again.test.ts': 44,
  'daemon/test/update/apart.test.ts': 26,
  'daemon/test/update/back-auto.test.ts': 33,
  'daemon/test/update/back-signed.test.ts': 42,
  'daemon/test/update/folders.test.ts': 20,
  'daemon/test/update/link.test.ts': 20,
  'daemon/test/update/power.test.ts': 198,
  'daemon/test/update/release.test.ts': 65,
  'daemon/test/update/rescue.test.ts': 171,
  'daemon/test/update/running.test.ts': 24,
  'daemon/test/update/second.test.ts': 86,
  'daemon/test/update/signed-only.test.ts': 29,
  'daemon/test/update/trial.test.ts': 160,
  'daemon/test/vault/canary.test.ts': 38,
  'daemon/test/vault/catch-words.test.ts': 23,
  'daemon/test/vault/home-git.test.ts': 31,
  'daemon/test/vault/intake.test.ts': 22,
  'daemon/test/vault/order.test.ts': 26,
  'daemon/test/views/schema.test.ts': 38,
  'daemon/test/voices/purging.test.ts': 32,
  'daemon/test/voices/strangers.test.ts': 30,
  'daemon/test/voices/told-to-others.test.ts': 22,
  'daemon/test/web/fetch.test.ts': 26,
  'evals/test/composition/answers.test.ts': 20,
  'evals/test/composition/fault-each-step.test.ts': 138,
  'evals/test/composition/lost-ack.test.ts': 28,
  'evals/test/composition/modules.test.ts': 52,
  'evals/test/composition/pause.test.ts': 55,
  'evals/test/composition/races.test.ts': 30,
  'evals/test/idle/load.test.ts': 31,
  'evals/test/journey-oj29/long-work.test.ts': 35,
  'evals/test/journey-s10/away.test.ts': 73,
  'evals/test/journey-s7/watcher.test.ts': 24,
  'evals/test/live/tasks.test.ts': 24,
  'evals/test/memory/figures.test.ts': 57,
  'evals/test/models/probe.test.ts': 65,
  'evals/test/runner/can-fail.test.ts': 117,
  'evals/test/runner/results.test.ts': 71,
  'evals/test/style/review.test.ts': 21,
  'evals/test/tasks/mail.test.ts': 77,
  'evals/test/tasks/pick.test.ts': 21,
  'evals/test/tasks/route.test.ts': 35,
  'evals/test/tasks/shared-sheet.test.ts': 47,
  'evals/test/told/killed.test.ts': 61,
  'evals/test/told/known.test.ts': 44,
  'evals/test/told/late.test.ts': 21,
  'tools/test/hook/hook.test.ts': 27,
  'tools/test/remembered/remembered.test.ts': 42,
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
