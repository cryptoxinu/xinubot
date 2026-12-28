import { onActionState } from '../../engine/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { setWorkRules } from '../../policy/registries.ts';
import { rulesOfTasks } from './work.ts';

declare module '../../host.ts' {
  interface PortMap {
    taskRules: ReturnType<typeof rulesOfTasks>;
  }
}

/**
 * What the owner has said of how a work is done holds also in a start without the part that learns tasks, so it is a core
 * module of its own (CHANGES 1361). It needs the files of the bots and nothing else.
 */
export const taskRulesModule = (): DaemonModule => ({
  name: 'task-rules',
  core: true,
  requires: ['homeRepo', 'blobs'],
  wire(h) {
    const rules = rulesOfTasks((r) => h.port('homeRepo').view(r));
    setWorkRules(rules);
    onActionState('*', '*', (t, a) => {
      rules.acted(t, a, () => h.port('blobs').readNow(a.payloadBlob) ?? new Uint8Array(), h.clock.now());
    });
    h.provide('taskRules', rules);
  },
});
