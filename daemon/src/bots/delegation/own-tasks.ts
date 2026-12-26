import type { JsonObject, Labels, TaskRecord } from '@xinu/proto';
import { type Reader, findRun, isActive } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { primaryOf } from '../../policy/settings.ts';
import { unionLabels } from '../../store/tx.ts';
import { facts } from '../../tools/files/parts.ts';
import { NONE } from '../../tools/labels.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import type { Board } from './board.ts';
import type { OwnerCancel } from './cancel.ts';
import { modeBelow } from './limits.ts';
import { callerOf, labelsOfCaller, originOf } from './links.ts';
import { isShownIn } from './loops.ts';
import type { DelegationParts } from './parts.ts';
import {
  type Task,
  findTask,
  isHandedOn,
  markedWith,
  runsFor,
  tasksWhere,
  without,
  writeTask,
} from './tasks.ts';

export interface TaskFilter {
  state?: TaskRecord['state'];
  mine?: boolean;
  limit?: number;
}
export interface TaskChange {
  taskId: string;
  state?: TaskRecord['state'];
  note?: string;
}
const USUAL = 20;
/** Of all texts together, before each is cut to its beginning. */
const MOST_CHARS = 9_000;
const BEGINNING = 200;
const MOST_NOTES = 40;

/** What a bot reads and writes of the board by itself (rules 31, 34 and 35). */
export class OwnTasks {
  readonly #p: DelegationParts;
  readonly #cancel: OwnerCancel;
  readonly #board: Board;

  constructor(p: DelegationParts, cancel: OwnerCancel, board: Board) {
    this.#p = p;
    this.#cancel = cancel;
    this.#board = board;
  }

  list({ state, mine = true, limit = USUAL }: TaskFilter, ctx: ToolContext): ToolResult {
    return this.#p.store().readTx((r) => {
      const run = callerOf(r, ctx);
      const all = tasksWhere(r, "space = ? AND title <> '' ORDER BY created_at DESC, id DESC", [run.space])
        .filter((k) => state === undefined || k.state === state)
        .filter((k) => sees(r, run, k, mine));
      const shown = all.slice(0, limit);
      let left = MOST_CHARS;
      const tasks = shown.map((k) => {
        const { text, notes, report } = k.body;
        const whole = JSON.stringify([text, notes, report]).length <= left;
        if (whole) left -= JSON.stringify([text, notes, report]).length;
        const more: JsonObject = whole
          ? {
              ...{ text, notes: notes.map(({ bot, text: note }) => ({ bot, note })) },
              ...(report === undefined ? {} : { report: { state: report.state, text: report.text } }),
            }
          : { text: text.slice(0, BEGINNING), cut: true };
        return { ...nameOf(k), ...more };
      });
      const labels = shown.map((k) => k.labels).reduce(unionLabels, { ...NONE, spaces: [run.space] });
      return {
        content: facts({ tasks, ...(all.length > shown.length ? { more: all.length - shown.length } : {}) }),
        ...{ origin: labels.untrusted ? 'untrusted' : 'agent', labels },
      };
    });
  }

  create({ title, body }: { title: string; body: string }, ctx: ToolContext): ToolResult {
    const p = this.#p;
    return ctx.commit((t) => {
      const run = callerOf(t, ctx);
      const labels = labelsOfCaller(t, run);
      const task: Task = {
        ...{ id: p.newId('tsk'), space: run.space, title, state: 'open', origin: originOf(labels), labels },
        ...{ mode: modeBelow(t, run.mode, run.bot), fromBot: run.bot, toBot: run.bot },
        ...{ threadId: run.threadId, createdAt: p.clock.now() },
        body: { v: 1, text: body, attempts: 0, notes: [] },
      };
      writeTask(t, task, run.threadId);
      return told(task);
    });
  }

  update({ taskId, state, note }: TaskChange, ctx: ToolContext): ToolResult {
    const p = this.#p;
    if (state === undefined && note === undefined)
      throw new XinuError('invalid_argument', 'say what is new: state or note');
    if (state === 'claimed')
      throw new XinuError('invalid_argument', 'a task is claimed by the run that begins with it', {
        field: 'state',
      });
    let ends = false;
    const result = ctx.commit((t) => {
      const run = callerOf(t, ctx);
      const task = findTask(t, taskId);
      if (task === null || task.space !== run.space || !sees(t, run, task, true))
        throw new XinuError('not_found', 'you have no such task here', { field: 'taskId' });
      if (isHandedOn(task) && task.fromBot === run.bot && !this.#holds(task, run)) {
        if (state !== 'cancelled' || note !== undefined)
          throw new XinuError('conflict', 'you gave this task away, so you can only cancel it');
        if (givenIn(t, task) !== run.threadId)
          throw new XinuError(
            'conflict',
            'this task was given away in another chat, so it is ended there or by the owner',
          );
        ends = true;
        return told(this.#cancel.in(t, taskId, 'sender'));
      }
      if (isHandedOn(task) && !isLeftTo(task, run)) this.#requireClaim(task, run, state);
      else if (isHandedOn(task) && state === 'open')
        throw new XinuError('invalid_argument', 'it is open already; say what is new, or end it');
      const labels = labelsOfCaller(t, run);
      const next: Task = markedWith(
        {
          ...(state === undefined || isHandedOn(task) ? task : without(task, 'leaseUntil')),
          state: state ?? task.state,
          body: {
            ...task.body,
            notes: [
              ...task.body.notes,
              ...(note === undefined
                ? []
                : [{ at: p.clock.now(), bot: run.bot, origin: originOf(labels), text: note }]),
            ].slice(-MOST_NOTES),
          },
        },
        note === undefined ? NONE : labels,
      );
      writeTask(t, next, run.threadId);
      // Nobody tries it again after that, and the talk that gave it away hears of it.
      if (isHandedOn(task) && task.state === 'open' && next.state !== 'open') this.#board.tellState(t, next);
      return told(next);
    });
    if (ends) this.#cancel.after(taskId, 'sender');
    return result;
  }

  /** The run that has it, while its lease lives (rule 34). */
  #holds(task: Task, run: Run): boolean {
    return task.claimedBy === run.id && (task.leaseUntil ?? 0) > this.#p.clock.now() && isActive(run.state);
  }
  #requireClaim(task: Task, run: Run, state: TaskChange['state']): void {
    if (!this.#holds(task, run) || task.state !== 'claimed')
      throw new XinuError('conflict', 'this run does not hold the task, so it changes nothing in it');
    if (state === 'open' || state === 'cancelled') throw notTheSender();
  }
}
const notTheSender = (): XinuError =>
  new XinuError(
    'policy_blocked',
    'whoever gave you the task ends it; say in your last message what is missing',
    { reason: 'not_the_sender' },
  );
/** The chat of the run that handed it on (R-524). */
function givenIn(r: Reader, task: Task): string | undefined {
  const by = runsFor(r, task)[0]?.parentId;
  return by === undefined ? undefined : findRun(r, by)?.threadId;
}
/**
 * No run is at work on it, whether it is to be tried again or was given up, and the owner has written to its bot in its own
 * thread: "leave it", or "that is done". What they say of it holds.
 */
const isLeftTo = (task: Task, run: Run): boolean =>
  task.state === 'open' && run.source === 'owner' && task.toBot === run.bot && task.threadId === run.threadId;

/** A bot sees what it gave, has or holds. The primary one can ask for all of the space. */
function sees(r: Reader, run: Run, k: Task, mine: boolean): boolean {
  if (!isShownIn(r, k, run.threadId)) return false;
  const has = (bot: string): boolean => k.fromBot === bot || k.toBot === bot;
  const asker = askerOf(r, run);
  // For another bot it reads only what that one knows as well (rule 21a), and the task that it was given.
  if (asker !== null) return has(run.bot) && (has(asker) || runsFor(r, k).some((x) => x.id === run.id));
  return has(run.bot) || (!mine && run.link === undefined && run.bot === primaryOf(r));
}
function askerOf(r: Reader, run: Run): string | null {
  if (run.parentId === undefined) return null;
  const above = r.prepare('SELECT bot FROM runs WHERE id = ?').get([run.parentId]);
  const bot = String(above?.['bot'] ?? run.bot);
  return bot === run.bot ? null : bot;
}

const nameOf = (k: Task): JsonObject => ({
  ...{ taskId: k.id, title: k.title, state: k.state },
  ...(k.fromBot === undefined ? {} : { fromBot: k.fromBot }),
  ...(k.toBot === undefined ? {} : { toBot: k.toBot }),
});
/** Says nothing that the bot has not written or named itself. */
const told = (k: Task): ToolResult => ({
  content: facts({ taskId: k.id, state: k.state }),
  ...{ origin: 'system', labels: ownLabels(k) },
});
const ownLabels = (k: Task): Labels => ({ ...NONE, spaces: [k.space] });
