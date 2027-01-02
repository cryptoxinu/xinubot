import type { Run } from '../engine/types.ts';
import type { DaemonModule } from '../host.ts';
import { setUnattendedGate } from '../policy/index.ts';
import '../unlock/ports.ts';
import { mayAct, noteSilence } from './silence.ts';

/** Whether work that nobody attends may have an effect outside. It is core: without it nothing would hold such work back. */
export function silenceModule(): DaemonModule {
  return {
    name: 'silence',
    core: true,
    requires: ['policy'],
    wire(h) {
      /** Written after the judgement, whose own transaction may be taken back. */
      const held: { run: Run; act: string; isPaused: boolean }[] = [];
      const tell = (): void => {
        const all = held.splice(0);
        if (all.length === 0) return;
        try {
          h.store.tx((t) => {
            for (const { run, act, isPaused } of all)
              if (isPaused) h.optional('ownerSessions')?.tellPaused(t, run);
              else noteSilence(t, run, act, h.clock.now());
          });
        } catch (e) {
          h.log.error('silence.notice', e);
        }
      };
      setUnattendedGate((run, r, act) => {
        const isPaused = h.optional('ownerSessions')?.isPaused(r, run) === true;
        if (!isPaused && mayAct(r, run, h.clock.now())) return true;
        if (held.push({ run, act, isPaused }) === 1) queueMicrotask(tell);
        return false;
      });
    },
  };
}
