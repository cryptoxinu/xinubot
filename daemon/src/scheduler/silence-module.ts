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
      const held: { run: Run; act: string }[] = [];
      const tell = (): void => {
        const all = held.splice(0);
        if (all.length === 0) return;
        try {
          h.store.tx((t) => {
            for (const { run, act } of all) noteSilence(t, run, act, h.clock.now());
          });
        } catch (e) {
          h.log.error('silence.notice', e);
        }
      };
      setUnattendedGate((run, r, act) => {
        if (mayAct(r, run, h.clock.now())) return true;
        if (held.push({ run, act }) === 1) queueMicrotask(tell);
        return false;
      });
    },
  };
}
