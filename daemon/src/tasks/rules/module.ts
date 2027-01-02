import { available } from '../pick/available.ts';
import { onActionState } from '../../engine/registry.ts';
import { actionsWhere } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { DaemonModule } from '../../host.ts';
import { type WorkRules, setWorkRules } from '../../policy/registries.ts';
import type { Tx } from '../../store/index.ts';
import { rulesToGive } from '../note.ts';
import { UNREAD_RULES, isUnread, isWorkOwed, payActions } from './unread.ts';
import { rulesOfTasks } from './work.ts';

declare module '../../host.ts' {
  interface PortMap {
    taskRules: ReturnType<typeof rulesOfTasks> & {
      /** Tells the steps of what ended in a start without this part. */
      payOwed(t: Tx): void;
    };
  }
}

/**
 * What the owner has said of how a work is done holds also in a start without the part that learns tasks, so it is a
 * module of its own (CHANGES 1361). In a start without this one the policy takes `UNREAD_RULES`, which forbid all of it.
 */
export const taskRulesModule = (): DaemonModule => ({
  name: 'task-rules',
  core: false,
  requires: ['homeRepo', 'blobs'],
  wire(h) {
    const rules = rulesOfTasks((r) => available(r, h.port('homeRepo')));
    const acted = (t: Tx, a: Action): void => {
      rules.acted(t, a, () => h.port('blobs').readNow(a.payloadBlob) ?? new Uint8Array(), h.clock.now());
    };
    const strict = (r: Parameters<WorkRules['of']>[0]): WorkRules => (isWorkOwed(r) ? UNREAD_RULES : rules);
    setWorkRules({
      came: (t, a, came, now) => {
        rules.came(t, a, came, now);
      },
      stands: (r, runId, now) => rules.stands(r, runId, now),
      holds: (r, runId, now) => strict(r).holds(r, runId, now),
      of: (r, a, now) => strict(r).of(r, a, now),
      wordsOf: (r, id) => (isUnread(id) ? UNREAD_RULES : rules).wordsOf(r, id),
    });
    onActionState('*', '*', acted);
    h.provide('taskRules', {
      ...rules,
      payOwed(t) {
        payActions(
          t,
          h.clock.now(),
          (id) => {
            // One that was purged meanwhile has nothing more to say.
            for (const a of actionsWhere(t, 'id = ?', [id])) acted(t, a);
          },
          (e) => {
            h.log.error('tasks.owed', e);
          },
        );
      },
    });
    h.provide('taskBlock', (r, runId) => {
      const along = rulesToGive(rules.given(r, runId, h.clock.now()));
      // The part that learns tasks tells whoever gets the work its rules, in each request. Without it nobody would.
      if (along !== null && h.optional('tasks') === null)
        throw new XinuError(
          'policy_blocked',
          "the owner's rules for this work cannot be told to anybody else now, so no part of it goes to anybody. Do the work yourself, in this run",
          { reason: 'task_rules' },
        );
      return along;
    });
  },
});
