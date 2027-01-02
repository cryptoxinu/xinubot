import { available } from '../pick/available.ts';
import type { Tx } from '../../store/index.ts';
import { audienceOfThreads } from '../../engine/automation-visibility.ts';
import { XinuError } from '../../errors.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import type { DaemonModule } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { registerHoldWords } from '../../scheduler/holds.ts';
import { beginsTask } from '../../scheduler/occurrences.ts';
import type { InputValue } from '../inputs/resolve.ts';
import { startTask, writeInputs } from '../pick/runs.ts';
import { taskAt } from '../teach/files.ts';
import { registerSourceReader } from './class.ts';
import { TASK_CHANGED, TASK_HOLD, TaskHolds } from './holds.ts';
import { priceReader } from './price-reader.ts';
import { runTask } from './run.ts';
import { ASKS_SITE, SiteRules } from './sites.ts';
import { type StandingParts, standingOf } from './standing.ts';
import { toolReader } from './tool-reader.ts';

declare module '../../host.ts' {
  interface PortMap {
    taskSettingsChanged: (t: Tx) => void;
  }
}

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
    wants: ['holds', 'systems', 'tasks', 'fetchPage', 'robots'],
    wire(h) {
      const newId = idMaker(h.clock);
      const p: StandingParts = {
        ...{ clock: h.clock, home: () => h.port('homeRepo') },
        tools: () => h.port('toolRegistry').all(),
      };

      registerHoldWords(TASK_HOLD, 'Its task is gone, or this does not fit it any more.');
      registerSourceReader(
        'tool',
        toolReader(() => h.optional('systems')?.readStep ?? null),
      );
      registerSourceReader(
        'fetch',
        priceReader(
          () => h.optional('fetchPage'),
          () => h.optional('robots'),
        ),
      );
      holds = new TaskHolds({ ...p, holds: () => h.optional('holds') });
      const its = holds;
      const sites = new SiteRules({ clock: h.clock, holds: () => h.optional('holds') });
      onNoticeAction(ASKS_SITE, (t, card, action) => {
        sites.answered(t, card.id, action);
      });
      h.provide('taskSettingsChanged', (t) => its.all(t));
      h.extend('homeRepo', (repo) => repo.onChange((t, _, { paths }) => its.changed(t, paths)));
      onNoticeAction(TASK_CHANGED, (t, card, action) => {
        its.answered(t, card.id, action);
      });

      h.provide('taskForm', (bot, a, threadId) =>
        h.store.readTx((r) => {
          const audience = threadId === undefined ? undefined : audienceOfThreads(r, [threadId]);
          const found = standingOf(p, r, bot, a, audience);
          return found === null ? null : { form: found.form, reason: found.reason };
        }),
      );
      h.provide('taskRunner', (i, a, signal) =>
        runTask(
          {
            find: (bot, x) =>
              h.store.readTx((r) => {
                const found = standingOf(p, r, bot, x);
                // What the owner has forbidden since holds also for one that goes on by the task as it was.
                const now =
                  found?.asItWas === undefined ? null : taskAt(available(r, p.home()), bot, x.task.name);
                return found === null || now === null ? found : { ...found, now };
              }),
            begins: (task) => {
              h.store.tx((t) => {
                beginsTask(t, i.occurrenceId, task.id);
              });
            },
            mayOpen: (bot, x, tasks, addresses) =>
              h.store.tx((t) => sites.why(t, { bot, a: x, tasks }, addresses)),
          },
          i,
          a,
          signal,
        ),
      );
      h.provide('beginTask', (t, a, run) => {
        const found = standingOf(p, t, run.bot, a);
        const row =
          found === null
            ? null
            : startTask(t, {
                ...{ id: newId('trn'), at: h.clock.now(), view: available(t, p.home()), bot: run.bot },
                ...{ task: a.task.name, threadId: run.threadId, runId: run.id },
                ...(found.asItWas === undefined
                  ? {}
                  : { asItWas: { task: found.task, version: found.asItWas } }),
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
        const older =
          found.asItWas === undefined
            ? ''
            : ' The owner has changed it since, and this routine goes by it as it was: by the steps that stand here, and not by those that its skill has now.';
        return `Do the task \`${a.task.name}\` that the owner has taught you, by its steps and its rules.${left}${older}`;
      });
    },
    work: async (h) => {
      await Promise.all([h.need('bots'), h.need('scheduler')]);
      h.store.tx((t) => holds?.all(t));
    },
  };
};
