import type { Reader } from '../engine/rows.ts';
import type { DaemonModule } from '../host.ts';
import { automationOf } from '../scheduler/attention.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { type Work, ownerGate } from './gate.ts';
import { ownersWord } from './less.ts';
import { Decisions } from './log.ts';

declare module '../host.ts' {
  interface PortMap {
    /** What stands behind an item that work of its own has made. */
    attentionWork: Work;
  }
}

/**
 * While nobody can say how loudly the work of a routine may be told of, it makes no sound. A reminder that the owner has
 * set still rings.
 */
export const UNKNOWN_WORK: Work = {
  behind(r, item) {
    const id = automationOf(r, item);
    if (id === null) return null;
    if (item.kind !== 'reminder') return { notify: 'inbox', isTheirs: false };
    return { notify: 'push', isTheirs: findAutomation(r, id)?.provenance === 'user' };
  },
  isMorningNear: () => false,
};

/**
 * The quiet hours, the most that a day may ring, and what the owner wants less of. They hold in every start, whichever
 * part is missing, so they are a core module of their own (R-665). The scheduler adds what it knows of its routines.
 */
export const attentionRulesModule = (): DaemonModule => ({
  name: 'attention-rules',
  core: true,
  requires: [],
  wants: ['attentionWork'],
  wire(h) {
    const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
    const decisions = new Decisions({ store: () => h.store, log: () => h.log });
    const work = (): Work => h.optional('attentionWork') ?? UNKNOWN_WORK;
    h.extend('attention', (at) => {
      at.lower(ownersWord({ read, decisions }));
      at.install(
        ownerGate({
          ...{ read, decisions },
          work: {
            behind: (r, item) => work().behind(r, item),
            isMorningNear: (r) => work().isMorningNear(r),
          },
        }),
      );
    });
  },
});
