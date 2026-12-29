import { available } from './available.ts';
import type { MessageBlock } from '@xinu/proto';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { spokenPlainly } from '../route/spoken.ts';
import { LIMITS } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';
import { filesOf, spaceOf, taskOf } from '../teach/files.ts';
import { saidIn } from '../teach/said.ts';
import { taskRunsOf } from './runs.ts';

const NOT_THIS =
  /^(?:no,? )?(?:not (?:this|that)(?: one| task)?|(?:that's|that is|this is) (?:the wrong (?:one|task)|not (?:it|what i meant))|wrong (?:one|task))$/u;
/** The owner says that the task which was taken is not the one they meant (rule 20). */
export const saysNotThis = (words: string): boolean => NOT_THIS.test(spokenPlainly(words));

/**
 * The task that "not that one" can mean, with the words that had started it: this run works on it, or the run right
 * before it did. Once something else was talked of, the words mean that.
 */
export function lastTaskRun(
  r: Reader,
  threadId: string,
  bot: string,
  now: string,
): { runId: string; task: string; words: string } | null {
  const x = r
    .prepare(
      `SELECT t.run_id FROM task_runs t JOIN runs x ON x.id = t.run_id
       WHERE x.thread_id = ?1 AND t.bot = ?2 AND (x.id = ?3 OR x.id = (
         SELECT y.id FROM runs y WHERE y.thread_id = ?1 AND y.id <> ?3 ORDER BY y.rowid DESC LIMIT 1))
       ORDER BY t.rowid DESC LIMIT 1`,
    )
    .get([threadId, bot, now]);
  if (x === undefined) return null;
  const runId = String(x['run_id']);
  const run = taskRunsOf(r, runId).at(-1);
  const words = wordsThatBegan(r, runId);
  return run === undefined || words === null ? null : { runId, task: run.task, words };
}
/** What the owner said first in a run, as `notFor` keeps it; null for a run in which they said nothing. */
export function wordsThatBegan(r: Reader, runId: string): string | null {
  const first = r
    .prepare("SELECT id, blocks FROM messages WHERE run_id = ? AND role = 'owner' ORDER BY n LIMIT 1")
    .get([runId]);
  if (first === undefined) return null;
  const { words } = saidIn(String(first['id']), JSON.parse(String(first['blocks'])) as MessageBlock[]);
  return words.replace(/\s+/g, ' ').trim().slice(0, LIMITS.text);
}

/** Keeps the words with the task as a case that it is not for; the oldest of twenty goes. */
export function keepNotFor(
  t: Tx,
  home: HomeRepo,
  w: { bot: string; deviceId: string },
  of: { task: string; words: string },
): TaskJson | null {
  const view = available(t, home, undefined, false);
  const task = taskOf(view, w.bot, of.task);
  if (task === null || of.words === '' || saysNotThis(of.words)) return null;
  const notFor = [...task.notFor.filter((x) => x !== of.words), of.words].slice(-LIMITS.notFor);
  home.commitIn(t, {
    ...{ verb: 'edit', actor: { kind: 'owner', deviceId: w.deviceId }, origin: 'owner' },
    files: filesOf(w.bot, { ...task, notFor }, spaceOf(view, w.bot, task.name) ?? ''),
  });
  return task;
}
