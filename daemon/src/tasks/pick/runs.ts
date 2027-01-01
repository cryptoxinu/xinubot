import type { Json, JsonObject } from '@xinu/proto';
import type { HomeView } from '../../bots/home-repo.ts';
import { lastChangeOf } from '../../bots/home-log.ts';
import { orderRun, runsOfOrder } from '../../engine/again.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { threadOfRun } from '../../store/talks.ts';
import { type InputValue, type Resolved, resolveInputs } from '../inputs/resolve.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { RuleRow, RunEnd, SourceRow } from '../plan-types.ts';
import type { Reached } from '../rules/progress.ts';
import type { KeptRates } from '../compare/rates.ts';
import type { Used } from '../lookup/planned.ts';
import type { Shape } from '../learned/shape.ts';
import type { TaskJson } from '../schema/types.ts';
import { pathOfTask } from './available.ts';
import { spaceOf, taskAt, taskOf, tasksOf } from '../teach/files.ts';

/** What the lookup of a run has to know after a new start of the daemon, and what a later question can use again (L89d). */
export interface Look {
  /** The card with a line for each place, and the one with the comparison. */
  card?: string;
  view?: string;
  /** What was typed at each place whose rows were read. */
  used: Record<string, Used[]>;
  /** The places that sent the browser away: nothing opens them again until the owner says to go on. */
  over: string[];
  /** The places where the learned steps led nowhere in this run, and those for which it has learned new ones (R-381). */
  missed?: string[];
  mended?: string[];
  /** The proofs whose steps led nowhere in this run. They are good for no later one either, whatever was found there then. */
  voided?: string[];
  /** What the run brought, for the next ones to be held against (rule 90). */
  shape?: Shape;
  /** The rates of the bank with which its rows were held against each other. */
  rates?: KeptRates;
}
export interface TaskRun extends Resolved {
  id: string;
  runId: string;
  bot: string;
  /** The id of the task. */
  task: string;
  version: string;
  rev: number;
  /** How far it is. Missing once the plan is gone. */
  reached?: Reached;
  /** How the rules stood when a leg or the run was over last. */
  rules?: RuleRow[];
  /** The revision of which the bot was told last. */
  told: number;
  /** Of a routine that goes on by its task as it was, for the owner has changed it so that the two do not fit. */
  asItWas?: TaskJson;
  look?: Look;
  again?: 'open' | 'used';
  maybe?: Maybe;
  refused?: string[];
}
/** Prices that an answer only told of: whether they are what was asked for, the owner is asked once. */
type Maybe = Pick<InputValue, 'name' | 'value'>[];
/** The plan of a run as its row holds it. One whose time is over is empty, and then nobody knows how far it was. */
interface Plan extends Resolved, Partial<Reached> {
  asked?: true;
  /** A field still needs clarification. They may be asked once more, or have been. */
  again?: 'open' | 'used';
  maybe?: Maybe;
  refused?: string[];
  rules?: RuleRow[];
  /** The card with the buttons at the end of the run. */
  card?: string;
  /** Of a part that another run was given: what the end of the whole has still to say of it. */
  say?: string;
  /** The run is over and others to whom it gave work away are not: how it ended is told once they are ready. */
  waits?: true;
  told?: number;
  asItWas?: TaskJson;
  look?: Look;
}
const read = (x: Record<string, unknown>): TaskRun & { asked: boolean } => {
  const plan = JSON.parse(String(x['plan'])) as Partial<Plan>;
  return {
    ...{ id: String(x['id']), runId: String(x['run_id']), bot: String(x['bot']), task: String(x['task']) },
    ...{ version: String(x['version']), rev: Number(x['rev']) },
    ...{ inputs: plan.inputs ?? [], missing: plan.missing ?? [], asked: plan.asked === true },
    told: plan.told ?? 1,
    ...(plan.again === undefined ? {} : { again: plan.again }),
    ...(plan.maybe === undefined ? {} : { maybe: plan.maybe }),
    ...(plan.refused === undefined ? {} : { refused: plan.refused }),
    ...(plan.rules === undefined ? {} : { rules: plan.rules }),
    ...(plan.asItWas === undefined ? {} : { asItWas: plan.asItWas }),
    ...(plan.look === undefined ? {} : { look: plan.look }),
    ...(plan.steps === undefined
      ? {}
      : {
          reached: {
            ...{ steps: plan.steps, sources: plan.sources ?? [] },
            ...(plan.at === undefined ? {} : { at: plan.at }),
          },
        }),
  };
};
/**
 * The tasks that a run works on, the first one first. A run that takes an order up again goes on with the tasks of the
 * one that had it, with their rules and as far as they were.
 */
export const taskRunsOf = (r: Reader, runId: string): (TaskRun & { asked: boolean })[] =>
  r
    .prepare(`SELECT * FROM task_runs WHERE run_id IN ${runsOfOrder(orderRun('?1'))} ORDER BY rowid`)
    .all([runId])
    .map(read);

/** The task that a run works on, with its steps and rules. Null: the owner has removed it. */
export function taskOfRun(view: HomeView | null, run: TaskRun): TaskJson | null {
  const now = taskOf(view, run.bot, run.task);
  return now === null ? null : (run.asItWas ?? now);
}

/** What runs of this talk have left to others, and what is still to be told of it. */
export const waitingIn = (r: Reader, threadId: string): TaskRun[] =>
  r
    .prepare(
      `SELECT t.* FROM task_runs t JOIN runs x ON x.id = t.run_id
       WHERE x.thread_id = ? AND t.plan ->> '$.waits' IS NOT NULL ORDER BY t.rowid`,
    )
    .all([threadId])
    .map(read);

export function taskRunAt(r: Reader, id: string): (TaskRun & { asked: boolean }) | null {
  const row = r.prepare('SELECT * FROM task_runs WHERE id = ?').get([id]);
  return row === undefined ? null : read(row);
}

/** The task that the owner asks for by its name or with `/name`, which code loads before the first request (rule 19). */
export function askedByName(
  view: HomeView | null,
  bot: string,
  space: string,
  words: string,
): TaskJson | null {
  const said = ` ${spokenPlainly(words)} `;
  const hits = tasksOf(view, bot, space).filter((t) => {
    if (new RegExp(`\\s/${t.name}(?![\\w-])`).test(` ${words.toLowerCase()} `)) return true;
    const title = t.title.toLowerCase();
    if (
      !new RegExp(
        `(?<![\\p{L}\\p{N}])${title.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
        'u',
      ).test(said)
    )
      return false;
    // One common word is a name only where little else is said: "Travel. Lisbon, 12 to 19 March."
    return title.includes(' ') || said.trim().startsWith(title);
  });
  const [only] = hits;
  return hits.length === 1 && only !== undefined && !isNotFor(only, words) ? only : null;
}
/** The owner has said of these very words that this task is not meant by them. */
export function isNotFor(task: Pick<TaskJson, 'notFor'>, words: string): boolean {
  const plain = spokenPlainly(words);
  return task.notFor.some((n) => spokenPlainly(n) === plain);
}

/** Starts the row of a task in a run, with the inputs that code finds. A second start gives the row that is there. */
export function startTask(
  t: Tx,
  o: {
    id: string;
    at: number;
    view: HomeView | null;
    bot: string;
    /** The name of its folder, as the owner or the model says it. */
    task: string;
    threadId: string;
    runId: string;
    /** The task as it was after an older change, for a routine that goes by that. */
    asItWas?: { task: TaskJson; version: string };
  },
): (TaskRun & { asked: boolean; json: TaskJson }) | null {
  const now = taskAt(o.view, o.bot, o.task);
  if (now === null) return null;
  const there = taskRunsOf(t, o.runId).find((x) => x.task === now.id);
  if (there !== undefined) return { ...there, json: there.asItWas ?? now };
  const json = o.asItWas?.task ?? now;
  const where = {
    bot: o.bot,
    space: spaceOf(o.view, o.bot, o.task) ?? '',
    threadId: o.threadId,
    runId: o.runId,
    at: o.at,
  };
  const reached: Reached = { steps: [], sources: [] };
  const plan: Plan = {
    ...{ ...resolveInputs(t, json, where), ...reached },
    ...(o.asItWas === undefined ? {} : { asItWas: json }),
  };
  const version = o.asItWas?.version ?? lastChangeOf(t, pathOfTask(o.view, o.bot, o.task))?.changeId ?? '';
  t.prepare(
    'INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
  ).run([o.id, o.runId, o.bot, json.id, version, JSON.stringify(cleaned(t, plan, o.threadId)), o.at]);
  return {
    id: o.id,
    runId: o.runId,
    bot: o.bot,
    task: json.id,
    version,
    ...{ rev: 1, told: 1 },
    ...{ inputs: plan.inputs, missing: plan.missing, reached },
    asked: false,
    ...(o.asItWas === undefined ? {} : { asItWas: json }),
    json,
  };
}
export function writeInputs(
  t: Tx,
  row: TaskRun,
  now: {
    inputs: InputValue[];
    missing: string[];
    asked: boolean;
    again?: 'open' | 'used';
    maybe?: Maybe;
    refused?: string[];
  },
): void {
  const { inputs, missing, asked, again, maybe, refused } = now;
  writePlan(t, row, {
    ...{ inputs, missing },
    ...(asked ? { asked: true } : {}),
    ...(again === undefined ? {} : { again }),
    ...(maybe === undefined ? {} : { maybe }),
    ...(refused === undefined ? {} : { refused }),
  });
}
/** What the checks at the end of a leg have found, and at the end of the run how that ended. */
export function writeEnd(
  t: Tx,
  row: TaskRun,
  { sources, rules }: { sources: SourceRow[]; rules: RuleRow[] },
  over?: { end: RunEnd; at: number },
): void {
  writePlan(t, row, { sources, rules });
  if (over !== undefined)
    t.prepare('UPDATE task_runs SET end = ?, ended_at = ? WHERE id = ?').run([over.end, over.at, row.id]);
}
/** What one row notes for the end: a field without a value goes. */
export function writeNote(
  t: Tx,
  row: Pick<TaskRun, 'id' | 'runId'>,
  more: Pick<Change, 'card' | 'say' | 'told' | 'waits' | 'look'>,
): void {
  writePlan(t, row, more);
}
/**
 * The owner wants the rest done. `isAll`: what was closed with a reason is tried once more, and they may be asked again.
 * What was done, or may have been, stays as it is. That a site sent the browser away counts for that try alone.
 */
export function reopen(t: Tx, row: TaskRun, isAll: boolean): void {
  if (!isAll || row.reached === undefined) return;
  const { steps, sources } = row.reached;
  writePlan(t, row, {
    asked: undefined,
    again: undefined,
    maybe: undefined,
    refused: undefined,
    steps: steps.filter((s) => s.state !== 'closed'),
    sources: sources.filter((s) => s.why === undefined),
    ...(row.look === undefined ? {} : { look: { ...row.look, over: [] } }),
  });
}
/**
 * The owner has changed a task while runs work on it: each goes on by it as it is now, as a new revision of its plan, in
 * the transaction of the change (rule 37 of the lane). What was done before stays done. Nobody else makes a revision. A
 * routine that goes by the task as it was does so to the end of its run.
 */
export const revise = (t: Tx, o: { bot: string; task: string; version: string }): void =>
  void t
    .prepare(
      `UPDATE task_runs SET rev = rev + 1, version = ? WHERE bot = ? AND task = ? AND plan ->> '$.asItWas' IS NULL AND EXISTS (
         SELECT 1 FROM runs x JOIN runs own ON own.id = task_runs.run_id
         WHERE x.root_id = own.root_id AND x.state IN ('queued', 'running', 'needs_owner'))`,
    )
    .run([o.version, o.bot, o.task]);
export const writeReached = (t: Tx, row: TaskRun, now: Reached): void => writePlan(t, row, { ...now });
type Change = { [K in keyof Plan]?: Plan[K] | undefined };
function writePlan(t: Tx, row: Pick<TaskRun, 'id' | 'runId'>, more: Change): void {
  const old = JSON.parse(
    String(t.prepare('SELECT plan FROM task_runs WHERE id = ?').get([row.id])?.['plan'] ?? '{}'),
  ) as JsonObject;
  t.prepare('UPDATE task_runs SET plan = ? WHERE id = ?').run([
    JSON.stringify(cleaned(t, without({ ...old, ...more }), threadOfRun(t, row.runId))),
    row.id,
  ]);
}
const without = (plan: object): object =>
  Object.fromEntries(Object.entries(plan).filter(([, x]) => x !== undefined));
const cleaned = (t: Tx, plan: object, thread: string | null): Json =>
  t.cleanJson(plan as unknown as JsonObject, thread);
