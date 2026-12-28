import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { registerHoldWords } from '../../scheduler/holds.ts';
import type { TaskAutomation } from '../../scheduler/forms.ts';
import type { InputValue } from '../inputs/resolve.ts';
import { startTask, writeInputs } from '../pick/runs.ts';
import { registerSourceReader } from './class.ts';
import { type Fits, fits } from './fit.ts';
import { TASK_HOLD, TaskHolds } from './holds.ts';
import { runTask } from './run.ts';
import { toolReader } from './tool-reader.ts';

const NAME = 'task-routines';

/**
 * A task that the owner has taught its bot, started by the clock or by what happens (L89c). The scheduler asks here which
 * form it has, what code does of it, and what a run of a model is told. In a start without this nothing of it runs.
 */
export const routinesModule = (): DaemonModule => {
  let holds: TaskHolds | null = null;
  return {
    name: NAME,
    core: false,
    requires: ['homeRepo', 'toolRegistry'],
    wants: ['holds', 'systems', 'tasks'],
    wire(h) {
      const newId = idMaker(h.clock);
      const view = (r: Reader) => h.port('homeRepo').view(r);
      const fitsAt = (r: Reader, bot: string, a: TaskAutomation): Fits | null =>
        fits(r, { view: view(r), bot, now: h.clock.now(), tools: h.port('toolRegistry').all() }, a);

      registerHoldWords(TASK_HOLD, 'Its task is gone, or this does not fit it any more.');
      registerSourceReader(
        'tool',
        toolReader(() => h.optional('systems')?.readStep ?? null),
      );
      holds = new TaskHolds({
        ...{ view, clock: h.clock, holds: () => h.optional('holds') },
        form: (r, bot, a) => fitsAt(r, bot, a),
      });
      const its = holds;
      h.extend('homeRepo', (repo) => repo.onChange((t, _, { paths }) => its.changed(t, paths)));

      h.provide('taskForm', (bot, a) =>
        h.store.readTx((r) => {
          const found = fitsAt(r, bot, a);
          return found === null ? null : { form: found.form, reason: found.reason };
        }),
      );
      h.provide('taskRunner', (i, a, signal) =>
        runTask({ readTx: (fn) => h.store.readTx(fn), view }, i, a, signal),
      );
      h.provide('beginTask', (t, a, run) => {
        const found = fitsAt(t, run.bot, a);
        const row =
          found === null
            ? null
            : startTask(t, {
                ...{ id: newId('trn'), at: h.clock.now(), view: view(t), bot: run.bot },
                ...{ task: a.task.name, threadId: run.threadId, runId: run.id },
              });
        if (found === null || row === null)
          throw new XinuError('not_found', 'this bot has no such task', { field: 'task' });
        // What somebody said in the thread of its cards is about those cards, and answers nothing here.
        const assumed = row.inputs.filter((i) => i.from === 'memory' || i.from === 'default');
        const inputs = found.task.inputs.flatMap((i): InputValue[] => {
          const own = found.inputs.find((x) => x.name === i.name) ?? assumed.find((x) => x.name === i.name);
          if (own !== undefined) return [own];
          return i.assume?.value === undefined
            ? []
            : [{ name: i.name, value: i.assume.value, from: 'default' }];
        });
        const missing = found.task.inputs
          .filter((i) => i.required && !inputs.some((x) => x.name === i.name))
          .map((i) => i.name);
        // Nobody is here, so the one question of a run counts as asked.
        writeInputs(t, row, { inputs, missing, asked: true });
        const left =
          missing.length === 0 ? '' : ` Leave out what is open (${missing.join(', ')}) and say so.`;
        return `Do the task \`${a.task.name}\` that the owner has taught you, by its steps and its rules.${left}`;
      });
    },
    work: async (h) => {
      await Promise.all([h.need('bots'), h.need('scheduler')]);
      h.store.tx((t) => holds?.all(t));
    },
  };
};
