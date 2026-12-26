import type { MessageBlock } from '@xinu/proto';
import type { HomeView } from '../../bots/home-repo.ts';
import { wasStopped } from '../../engine/links.ts';
import type { RunIsOver } from '../../engine/registry.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { isNotFor, writeEnd, taskRunsOf, type TaskRun } from '../pick/runs.ts';
import { saysNotThis, wordsThatBegan } from '../pick/not-this.ts';
import type { TaskJson } from '../schema/types.ts';
import { taskOf } from '../teach/files.ts';
import { ownText } from '../../engine/stop-words.ts';
import { type AtEnd, closingOf, endOf, missingLines, wordsAtEnd } from './closing.ts';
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
const atEnd = ({ row, task }: AtWork, answers: readonly string[]): AtEnd => ({
  ...{ reached: row.reached ?? { steps: [], sources: [] }, missing: row.missing },
  ...{ rules: row.rules ?? [], result: shownIn(answers, task) },
});

/** At the end of a leg: what was checked goes into the row, so the next one and the end know it (rule 31). */
export function closeLegOf(t: Tx, view: View, runId: string): void {
  const answers = answersOf(t, runId);
  for (const x of tasksIn(t, view, runId)) {
    const closing = closingOf(x.task, atEnd(x, answers));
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

/**
 * The end of a run of a task, whatever ended it, in the transaction of that end: how it ended, how each rule stands, and
 * what code says of it to whoever reads along (rules 31 to 35).
 */
export function closeRunOf(t: Tx, view: View, runId: string, over: RunIsOver, now: number): void {
  const run = readRun(t, runId);
  const answers = answersOf(t, runId);
  const isStopped = wasStopped({ state: over.state, reason: over.reason });
  const isWell = over.state === 'succeeded' || over.state === 'nothing_to_do';
  const how = isStopped ? 'stopped' : isWell ? 'well' : 'broken';
  const all: string[] = [];
  for (const x of tasksIn(t, view, runId)) {
    const at = atEnd(x, answers);
    const closing = closingOf(x.task, at);
    const isWorked = isBegun(x) || at.result !== null;
    const missing = isWorked ? missingLines(x.task, at, closing) : [];
    const end = endOf(how, at, closing, missing);
    writeEnd(t, x.row, closing, { end, at: now });
    // What another run began tells that run by its answer, and a run that nobody reads along has no chat.
    if (!run.attended || run.parentId !== undefined || isUnmeant(t, runId, x.task)) continue;
    // One that was not begun says something only when it broke off without a word of anybody.
    if (!isWorked && (isStopped || isWell || hasSpoken(t, runId))) continue;
    const words = wordsAtEnd(
      x.task,
      end,
      isWorked ? closing : { sources: [], rules: [] },
      missing,
      answers.length > 0,
    );
    if (words !== '') all.push(words);
  }
  if (all.length === 0) return;
  t.putMessage({
    ...{ role: 'system', source: 'system', origin: 'system', threadId: run.threadId, runId },
    blocks: all.map((text): MessageBlock => ({ type: 'text', text })),
  });
}

/** An answer as the owner's rules for the tasks of its run want it: rows left out and put in order, with a line on it. */
export const mendedFor = (r: Reader, view: View, runId: string, text: string): string =>
  tasksIn(r, view, runId).reduce((now, { task }) => mendedText(now, task), text);
