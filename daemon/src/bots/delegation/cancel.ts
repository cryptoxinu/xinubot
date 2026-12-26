import { isActive } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import type { Board } from './board.ts';
import type { DelegationParts } from './parts.ts';
import { type Task, findTask, isHandedOn, runsFor, without, writeTask } from './tasks.ts';

/** The owner, or the bot that gave it away, takes a task back: it is over, and so is every run for it (rule 38). */
export class OwnerCancel {
  readonly #p: DelegationParts;
  readonly #board: Board;

  constructor(p: DelegationParts, board: Board) {
    this.#p = p;
    this.#board = board;
  }

  /** In the transaction of the request: nothing starts any more. `after` ends what is under way. */
  in(t: Tx, id: string, by: string): Task {
    const task = findTask(t, id);
    if (task === null) throw new XinuError('not_found', 'no such task');
    if (task.state === 'cancelled') return task;
    if (task.state === 'done') throw new XinuError('conflict', 'this task is done');
    // First the task, so that the end of its run finds it cancelled and wakes nobody.
    const over: Task = { ...without(task, 'leaseUntil'), state: 'cancelled' };
    writeTask(t, over, over.threadId ?? null);
    for (const run of runsFor(t, task)) if (isActive(run.state)) this.#p.linked().cancelIn(t, run.id, by);
    if (isHandedOn(over) && by !== 'sender') this.#board.tellState(t, over);
    return findTask(t, id) ?? over;
  }

  after(id: string, by: string): void {
    const runs = this.#p.store().readTx((r) => {
      const task = findTask(r, id);
      return task?.state === 'cancelled' ? runsFor(r, task) : [];
    });
    for (const run of runs) if (this.#p.engine().underWay(run.id)) this.#p.engine().cancel(run.id, by);
  }
}
