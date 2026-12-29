import type { MessageBlock } from '@xinu/proto';
import { labelsOfRun } from '../../bots/delegation/answer.ts';
import type { HomeView } from '../../bots/home-repo.ts';
import { wasStopped } from '../../engine/links.ts';
import type { RunIsOver } from '../../engine/registry.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import type { Tx } from '../../store/index.ts';
import { isNotFor, writeEnd, writeNote, taskRunsOf, type TaskRun } from '../pick/runs.ts';
import { saysNotThis, wordsThatBegan } from '../pick/not-this.ts';
import type { TaskJson } from '../schema/types.ts';
import { taskOf } from '../teach/files.ts';
import { ownText } from '../../engine/stop-words.ts';
import {
  type AtEnd,
  type Closing,
  closingOf,
  endOf,
  hasOpenStep,
  missingLines,
  wordsAtEnd,
} from './closing.ts';
import { openLines, pickText } from '../compare/compare.ts';
import { comparisonIn, resultOf } from '../compare/stored.ts';
import { offerToGoOn } from './offer.ts';
import type { Result } from './rows.ts';
import { mendedText, resultIn } from './tables.ts';

type View = (r: Reader) => HomeView | null;
interface AtWork {
  row: TaskRun;
  task: TaskJson;
}
/** The tasks of a run that were begun, by the record. One that a message only spoke of has no rules to report on. */
const tasksIn = (r: Reader, view: View, runId: string): AtWork[] =>
  taskRunsOf(r, runId).flatMap((row) => {
    const task = taskOf(view(r), row.bot, row.task);
    return task === null || row.reached === undefined ? [] : [{ row, task }];
  });
const isBegun = ({ row }: AtWork): boolean =>
  (row.reached?.steps.length ?? 0) + (row.reached?.sources.length ?? 0) > 0;

/** What the bot itself said in a run, the newest first. */
const answersOf = (r: Reader, runId: string): string[] =>
  r
    .prepare(
      "SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot' AND origin = 'agent' ORDER BY n DESC",
    )
    .all([runId])
    .map((m) =>
      (JSON.parse(String(m['blocks'])) as MessageBlock[])
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('\n'),
    )
    .filter((text) => text.trim() !== '');
const hasSpoken = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM messages WHERE run_id = ?1 AND role <> 'owner'
       UNION ALL SELECT 1 FROM cards WHERE run_id = ?1 LIMIT 1`,
    )
    .get([runId]) !== undefined;
const shownIn = (answers: readonly string[], task: TaskJson): Result | null => {
  for (const text of answers) {
    const result = resultIn(text, task);
    if (result !== null) return result;
  }
  return null;
};
/** What code read and put into the comparison counts before any table of an answer. */
function atEnd(r: Reader, { row, task }: AtWork, answers: readonly string[]): AtEnd {
  const comparison = comparisonIn(r, row, task);
  return {
    ...{ reached: row.reached ?? { steps: [], sources: [] }, missing: row.missing },
    ...{
      rules: row.rules ?? [],
      result: comparison === null ? shownIn(answers, task) : resultOf(comparison),
    },
  };
}

/** At the end of a leg: what was checked goes into the row, so the next one and the end know it (rule 31). */
export function closeLegOf(t: Tx, view: View, runId: string): void {
  const answers = answersOf(t, runId);
  for (const x of tasksIn(t, view, runId)) {
    const closing = closingOf(x.task, atEnd(t, x, answers));
    if (isBegun(x) || closing.rules.some((r) => r.state === 'broken')) writeEnd(t, x.row, closing);
  }
}

/** "Not that one" has ended it, or was said of these words before. The bot has answered that already. */
function isUnmeant(t: Tx, runId: string, task: TaskJson): boolean {
  if (isNotFor(task, wordsThatBegan(t, runId) ?? '')) return true;
  const last = t
    .prepare("SELECT blocks FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY n DESC LIMIT 1")
    .get([runId]);
  const words = ownText(JSON.parse(String(last?.['blocks'] ?? '[]')) as MessageBlock[]);
  return words !== null && saysNotThis(words);
}

/** What the owner reads of one task at the end of its run. */
interface Said {
  row: Pick<TaskRun, 'id' | 'runId'>;
  words: string;
  isDone: boolean;
  /** A part was closed with a reason, and there is more to do beside it. */
  canLeaveOut: boolean;
}
const hasReason = ({ row }: AtWork, { sources }: Closing): boolean =>
  [...(row.reached?.steps ?? []), ...sources].some((x) => x.why !== undefined);

/** What was noted of the parts that other runs were given and that ended before this one, once. */
function saidOfParts(t: Tx, rootId: string): Said[] {
  const rows = t
    .prepare(
      `SELECT x.id, x.run_id, x.plan ->> '$.say' AS say FROM task_runs x JOIN runs r ON r.id = x.run_id
       WHERE r.root_id = ? AND x.plan ->> '$.say' IS NOT NULL ORDER BY x.rowid`,
    )
    .all([rootId]);
  return rows.map((x): Said => {
    const row = { id: String(x['id']), runId: String(x['run_id']) };
    writeNote(t, row, { say: undefined });
    return { row, words: String(x['say']), isDone: false, canLeaveOut: false };
  });
}
const isAtWork = (r: Reader, rootId: string, threadId: string): boolean =>
  r
    .prepare('SELECT 1 FROM runs WHERE root_id = ? AND thread_id = ? AND ended_at IS NULL LIMIT 1')
    .get([rootId, threadId]) !== undefined;

/** In a talk it is a message. A run that nobody reads along with shows what it has to say on a card, as its result. */
function tell(t: Tx, to: Run, all: readonly string[]): void {
  if (to.attended)
    t.putMessage({
      ...{ role: 'system', source: 'system', origin: 'system', threadId: to.threadId, runId: to.id },
      blocks: all.map((text): MessageBlock => ({ type: 'text', text })),
    });
  else
    t.putCard({
      ...{ kind: 'text', threadId: to.threadId, runId: to.id, createdBy: 'engine' },
      ...{ labels: labelsOfRun(t, to), body: { markdown: all.join('\n\n').replaceAll('\n', '  \n') } },
    });
}

/**
 * The end of a run of a task, whatever ended it, in the transaction of that end: how it ended, how each rule stands, and
 * what code says of it to the owner, with buttons to go on (rules 31 to 35). What a part of the work did not do is told
 * where the whole of it was asked for, at its end, or right away when that is over.
 */
export function closeRunOf(t: Tx, view: View, runId: string, over: RunIsOver, now: number): void {
  const run = readRun(t, runId);
  const root = readRun(t, run.rootId);
  const isPart = root.threadId !== run.threadId;
  const answers = answersOf(t, runId);
  const isStopped = wasStopped({ state: over.state, reason: over.reason });
  const isWell = over.state === 'succeeded' || over.state === 'nothing_to_do';
  const how = isStopped ? 'stopped' : isWell ? 'well' : 'broken';
  const all: Said[] = [];
  // Nobody needs a second stretch to speak of a task, so such a run was at work on it, also where it came to none of its places.
  const isLong = (run.leg ?? 1) > 1;
  for (const x of tasksIn(t, view, runId)) {
    const at = { ...atEnd(t, x, answers), hasWorked: isLong };
    const closing = closingOf(x.task, at);
    const isWorked = isLong || isBegun(x) || at.result !== null;
    const missing = isWorked ? missingLines(x.task, at, closing) : [];
    const end = endOf(how, at, closing, missing);
    writeEnd(t, x.row, closing, { end, at: now });
    if (isUnmeant(t, runId, x.task)) continue;
    // One that was not begun says something only when it broke off without a word of anybody.
    if (!isWorked && (isStopped || isWell || hasSpoken(t, runId))) continue;
    if (isPart || !run.attended) {
      // Nobody waits here for a word that all is well, and whoever stopped it knows.
      if (end === 'done' || isStopped) continue;
    }
    const words = wordsAtEnd(
      x.task,
      end,
      isWorked ? closing : { sources: [], rules: [] },
      missing,
      answers.length > 0,
    );
    const canLeaveOut = hasReason(x, closing) && (!isWell || hasOpenStep(x.task, at, closing));
    if (words !== '') all.push({ row: x.row, words, isDone: end === 'done', canLeaveOut });
  }
  if (isPart) {
    if (all.length === 0) return;
    if (run.attended)
      tell(
        t,
        run,
        all.map((x) => x.words),
      );
    const ofPart = all.map(({ row, words }) => ({ row, say: `Of a part that was handed on:\n${words}` }));
    if (!isAtWork(t, root.id, root.threadId))
      tell(
        t,
        root,
        ofPart.map((x) => x.say),
      );
    else for (const { row, say } of ofPart) writeNote(t, row, { say });
    return;
  }
  all.push(...saidOfParts(t, run.rootId));
  if (all.length === 0) return;
  tell(
    t,
    run,
    all.map((x) => x.words),
  );
  const open = all.find((x) => !x.isDone);
  if (open !== undefined)
    offerToGoOn(t, run, over, { row: open.row, canLeaveOut: all.some((x) => x.canLeaveOut) });
}

/**
 * An answer as the owner's rules for the tasks of its run want it: rows left out and put in order, with a line on it. Once
 * the comparison is shown, code says above the answer which row is the pick of each group and links its page (rules 74 and
 * 105). What the bot wrote stays as it wrote it: nobody can tell from its words which row it means.
 */
export const mendedFor = (r: Reader, view: View, runId: string, text: string): string =>
  tasksIn(r, view, runId).reduce((now, { row, task }) => {
    const mended = mendedText(now, task);
    const comparison = row.look?.view === undefined ? null : comparisonIn(r, row, task);
    if (comparison === null) return mended;
    // It is said once, and again only when the rows have changed since.
    const told = [mended, ...answersOf(r, runId)];
    const isNew = (line: string): boolean => line !== '' && !told.some((x) => x.includes(line));
    const parts = [...[pickText(comparison)].filter(isNew), mended, ...openLines(comparison).filter(isNew)];
    return parts.filter((x) => x !== '').join('\n\n');
  }, text);
