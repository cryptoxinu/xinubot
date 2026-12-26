import type { RunPlan } from '../../src/engine/types.ts';
import type { DaemonModule, Host } from '../../src/host.ts';
import { textOf } from './loop-lab.ts';
import type { Seen } from './scripted-provider/script.ts';

/** Stands in the request for a checkpoint, and in no other. */
export const ASKS_CHECKPOINT = 'this stretch of the work is over';
/** In the talk itself, or over a record of it when that brought none. */
export const asksCheckpoint = (s: Seen | undefined): boolean =>
  [ASKS_CHECKPOINT, 'Write only the five parts now'].some((words) => textOf(s).includes(words));

/** A checkpoint as a model writes one. */
export const checkpoint = (done: string, next = 'the rest', more: { files?: string } = {}): string =>
  [
    `## Done\n- ${done}`,
    `## Next\n- ${next}`,
    `## Files\n- ${more.files ?? 'none'}`,
    '## Child tasks\n- none',
    '## Open questions\n- none',
  ].join('\n');

/** The planner that ships, with legs that are soon over. */
export function shortLegs(h: Pick<Host, 'extend'>, stepLimit: number, more: Partial<RunPlan> = {}): void {
  h.extend('planner', (p) => {
    const plan = p.plan.bind(p);
    p.plan = (run) => ({ ...plan(run), stepLimit, ...more });
  });
}
export const withShortLegs = (m: DaemonModule, stepLimit: number): DaemonModule => ({
  ...m,
  wire(h) {
    m.wire(h);
    shortLegs(h, stepLimit);
  },
});
