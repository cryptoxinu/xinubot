import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { type Automation, type Trigger, type Watch, isTimed } from './automation.ts';
import { closest, perMonth } from './cron.ts';

/**
 * R-166, in the order in which a job takes them. `code`: no model unless the code fails. `check`: a model runs only when
 * code has found something. `model`: a model at every firing.
 */
export type Form = 'code' | 'check' | 'model';
/** One whose work is a task that the owner has taught its bot. */
export type TaskAutomation = Automation & { task: NonNullable<Automation['task']> };
export const isOfTask = (a: Automation): a is TaskAutomation => a.task !== undefined;
/**
 * L89c: what the steps of its task need, and why. Null: the bot has no such task. It throws when the task is there and
 * this may not run it so: with an input that the task does not have, or with a tool that the task does not use. `threadId`:
 * the talk that is about to make or change it, whose readers will read its cards.
 */
export type TaskForm = (
  bot: string,
  a: TaskAutomation,
  threadId?: string,
) => { form: 'code' | 'model'; reason: string } | null;
/**
 * A run of a model works on the task that its routine names: it is bound to that task as if the owner had asked for it, in
 * the transaction of the run, and is told what to do. It throws when there is no such task any more.
 */
export type BeginTask = (
  t: Tx,
  a: TaskAutomation,
  run: { id: string; bot: string; space: string; threadId: string },
) => string;

/** Why a task throws that has nothing more to do: a day that its routine names is behind us. Nothing is wrong with it. */
export const TASK_OVER = 'task_over';
export const isTaskOver = (e: unknown): boolean =>
  e instanceof XinuError && e.details?.['reason'] === TASK_OVER;

const MINUTE = 60_000;
export const SHORTEST_MS = 5 * MINUTE;
export const MODEL_EVERY_MS = 24 * 60 * MINUTE;

/** Whether what fires it has looked at values in code already. A time has not. */
const comparesValues = (t: Trigger): boolean =>
  t.kind === 'group' ? t.any.every(comparesValues) : !isTimed(t);

export function formOf(
  a: Automation,
  bot: string,
  taskForm: TaskForm | null = null,
  threadId?: string,
): Form {
  if (isOfTask(a)) {
    if (taskForm === null)
      throw new XinuError('unsupported', 'a task cannot be run by the clock yet', {
        ...{ kind: 'not_built', lane: 'L89c', field: 'task' },
      });
    const found = taskForm(bot, a, threadId);
    if (found === null) throw new XinuError('not_found', 'this bot has no such task', { field: 'task' });
    return found.form;
  }
  // Work of ours with money of its own may ask for one run of a model.
  if (a.job !== undefined) return a.budget.perRunMicro > 0 ? 'check' : 'code';
  if (a.script !== undefined) return 'code';
  return a.gate !== undefined || a.brief === true || comparesValues(a.trigger) ? 'check' : 'model';
}

/** Rule 53. What is refused is told with the form to try in its place. */
export function requireForm(a: Automation, form: Form): void {
  const gap = closestOf(a.trigger);
  if (form === 'model' && gap < MODEL_EVERY_MS)
    throw new XinuError(
      'invalid_argument',
      'a prompt alone runs once in 24 hours at most. Put a check before it: `gate` with a script that answers {"wake": true} only when there is something to do. Or let a script do all of it',
      { field: 'trigger', next: 'check' },
    );
  if (isOfTask(a) && form === 'model') {
    // Code says why this one needs a model, so nobody has to.
    if (a.budget.perRunMicro === 0)
      throw new XinuError('invalid_argument', 'this task needs a model each time, and so a budget', {
        field: 'budget',
      });
    if (a.task.watch !== undefined)
      throw new XinuError(
        'invalid_argument',
        'only a task that runs as code can be watched, for a model may write the same thing in two ways. Leave out `watch`, and it tells the owner each time',
        { field: 'task.watch' },
      );
  } else if (form === 'model' && a.why === undefined)
    throw new XinuError(
      'invalid_argument',
      'a prompt with no check calls a model each time. Say in `why` what needs one each time, in 20 to 200 characters, or put a check before it in `gate`',
      { field: 'why', next: 'check' },
    );
  if (gap < SHORTEST_MS)
    throw new XinuError('invalid_argument', 'an automation runs every 5 minutes at most', {
      field: 'trigger',
    });
}
function closestOf(t: Trigger): number {
  if (t.kind === 'cron') return closest(t.expr, t);
  return t.kind === 'group' ? Math.min(...t.any.map(closestOf)) : Infinity;
}

/** What a watch waits for, in the words of the sheet. */
export function watchWords({ field, only }: Watch): string {
  if (field === undefined)
    return only === undefined
      ? 'something in its rows changed'
      : `a row is ${only === 'new' ? 'new' : 'gone'}`;
  if (only === 'new' || only === 'gone') return `a row is ${only}`;
  return only === undefined ? `${field} changed` : `${field} went ${only}`;
}

/** How often a month at most the clock starts it. Null: something else does. */
export function runsPerMonth(t: Trigger): number | null {
  if (t.kind === 'cron') return perMonth(t.expr, t);
  if (t.kind === 'once') return 1;
  if (t.kind === 'event_source' && t.source.type !== 'registered')
    return Math.ceil((31 * 24 * 60) / t.source.everyMinutes);
  return null;
}
