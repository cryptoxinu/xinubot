import { sha256Hex } from '@xinu/proto/signing';
import type { HomeView } from '../../bots/home-repo.ts';
import { sentByEngine } from '../../engine/registry.ts';
import { type Reader, findRun, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { WORK } from '../../policy/asks.ts';
import type { WorkRules, WorkSays } from '../../policy/registries.ts';
import { wordsThatBegan } from '../pick/not-this.ts';
import { type TaskRun, isNotFor, taskRunAt, taskRunsOf } from '../pick/runs.ts';
import type { TaskJson } from '../schema/types.ts';
import { taskOf } from '../teach/files.ts';
import { type HeldTask, verdictOf } from './before.ts';

/** So long after a task the messages of its chat may still be about what it found. */
const LATER_MS = 24 * 60 * 60_000;

interface AtWork extends HeldTask {
  row: TaskRun;
}

/** The runs from this one up to the one that a message began. */
function familyOf(r: Reader, runId: string): Run[] {
  const all = [readRun(r, runId)];
  for (let up = all[0]?.parentId; up !== undefined;) {
    const above = findRun(r, up);
    if (above === null) break;
    all.push(above);
    up = above.parentId;
  }
  return all;
}

/** The task runs whose rules hold for a run: its own, those of the runs above it, else what the chat did right before. */
function rowsAtWork(r: Reader, runId: string, now: number): { row: TaskRun; isLater: boolean }[] {
  const family = familyOf(r, runId);
  const own = family.flatMap((run) => taskRunsOf(r, run.id));
  if (own.length > 0) return own.map((row) => ({ row, isLater: false }));
  const top = family.at(-1);
  if (top?.source !== 'owner') return [];
  // A reset starts anew, as for whatever else a chat has heard.
  const last = r
    .prepare(
      `SELECT t.run_id FROM task_runs t JOIN runs x ON x.id = t.run_id
       WHERE x.thread_id = ?1 AND x.id <> ?2 AND t.created_at > ?3 AND t.created_at >= ifnull(
         (SELECT max(started_at) FROM sessions WHERE thread_id = ?1 AND reason = 'reset'), 0)
       ORDER BY t.rowid DESC LIMIT 1`,
    )
    .get([top.threadId, top.id, now - LATER_MS]);
  return last === undefined
    ? []
    : taskRunsOf(r, String(last['run_id'])).map((row) => ({ row, isLater: true }));
}

/** The rule and, where it wants to be asked once for a place, a digest of that place. No id has a dot in it. */
const idOf = (row: TaskRun, rule: string, origin?: string): string =>
  [`${WORK}${row.id}`, rule, ...(origin === undefined ? [] : [sha256Hex(origin).slice(0, 16)])].join('.');

/** Whether the owner has said yes in this run, or in one beside it, to an action for which this rule asked. */
const saidYes = (r: Reader, rootId: string, ruleId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM actions a JOIN runs x ON x.id = a.run_id, json_each(a.decision, '$.rules') j
       WHERE x.root_id = ? AND a.authorised_by LIKE 'approval:%'
         AND a.state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed', 'failed')
         AND json_extract(j.value, '$.ruleId') = ? LIMIT 1`,
    )
    .get([rootId, ruleId]) !== undefined;

/**
 * The owner's rules for a taught task, before every action of its run and of the runs below it (R-376, R-606). `view`
 * gives the tasks as they are now, so a rule that was said a moment ago holds, and one that is taken back does not.
 */
export function rulesOfTasks(view: (r: Reader) => HomeView | null): WorkRules {
  const tasksAt = (r: Reader, runId: string, now: number): AtWork[] => {
    const rows = rowsAtWork(r, runId, now);
    if (rows.length === 0) return [];
    const home = view(r);
    // Not to know the rules is not to have none.
    if (home === null) throw new XinuError('unsupported', 'the tasks of this run cannot be read');
    return rows.flatMap(({ row, isLater }) => {
      const json = taskOf(home, row.bot, row.task);
      if (json === null) return [];
      if (!isLater) return [{ row, json }];
      // "Not that one": what was taken for this task had nothing to do with it.
      return isNotFor(json, wordsThatBegan(r, row.runId) ?? '') ? [] : [{ row, json, isLater }];
    });
  };
  const ruleAt = (r: Reader, id: string): { task: TaskJson; words: string } | null => {
    const [row, rule] = id.slice(WORK.length).split('.');
    const at = taskRunAt(r, row ?? '');
    const task = at === null ? null : taskOf(view(r), at.bot, at.task);
    const words = task?.rules.find((x) => x.id === rule)?.words;
    return task === null || words === undefined ? null : { task, words };
  };
  return {
    holds: (r, runId, now) => tasksAt(r, runId, now).some(({ json }) => json.rules.length > 0),
    of(r, a, now): WorkSays | null {
      const tasks = tasksAt(r, a.runId, now);
      if (tasks.length === 0) return null;
      const { rootId } = readRun(r, a.runId);
      const rowOf = (task: string): TaskRun => {
        const row = tasks.find((x) => x.json.id === task)?.row;
        if (row === undefined) throw new XinuError('not_found', 'no such task in this run');
        return row;
      };
      const v = verdictOf(tasks, a, ({ task, rule }, origin) =>
        saidYes(r, rootId, idOf(rowOf(task), rule.id, origin)),
      );
      switch (v.is) {
        case 'ok':
          return null;
        case 'refused':
          // Its card is the owner's own hand: a rule for the bot does not keep the owner from pressing it.
          return { answer: sentByEngine(a) ? 'ask' : 'block', ruleIds: [idOf(rowOf(v.task), v.rule.id)] };
        case 'too_early':
          return { answer: 'block', ruleIds: [idOf(rowOf(v.task), v.rule?.id ?? 'order')] };
        case 'asks':
          return {
            answer: 'ask',
            ruleIds: v.rules.flatMap(({ task, rule, origins, each }) => [
              ...(each ? [idOf(rowOf(task), rule.id)] : []),
              ...origins.map((origin) => idOf(rowOf(task), rule.id, origin)),
            ]),
          };
      }
    },
    wordsOf(r, id) {
      const found = ruleAt(r, id);
      return found === null
        ? null
        : { work: found.task.title, rule: found.words.replace(/\s+/g, ' ').trim() };
    },
  };
}
