import type { Run } from '../engine/types.ts';
import type { DaemonModule } from '../host.ts';
import { setUnattendedGate } from '../policy/index.ts';
import { mayAct, noteSilence } from './silence.ts';

/** Whether work that nobody attends may have an effect outside. It is core: without it nothing would hold such work back. */
export function silenceModule(): DaemonModule {
  return {
    name: 'silence',
    core: true,
    requires: ['policy'],
    wire(h) {
      /** Written after the judgement, whose own transaction may be taken back. */
      const held: Run[] = [];
      const tell = (): void => {
        const runs = held.splice(0);
        if (runs.length === 0) return;
        try {
          h.store.tx((t) => {
            for (const run of runs) noteSilence(t, run, h.clock.now());
          });
        } catch (e) {
          h.log.error('silence.notice', e);
        }
      };
      setUnattendedGate((run, r) => {
        if (mayAct(r, run, h.clock.now())) return true;
        if (held.push(run) === 1) queueMicrotask(tell);
        return false;
      });
    },
  };
}
