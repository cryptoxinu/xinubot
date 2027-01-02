import type { Reader } from '../../engine/rows.ts';
import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Automation, Trigger } from '../automation.ts';
import { leavesOf } from './kinds.ts';
import { findSource } from './port.ts';

/** For all of it. Whoever wants the version waits so long. */
const PREPARE_MS = 30_000;

export interface PreparedAutomation {
  a: Automation;
  /** In the transaction that saves it, and before it is shown. */
  recheck: (r: Reader) => void;
}

/** The automation with what its registered sources have looked up for it. Most have nothing to look up. */
export async function prepared(
  clock: Clock,
  a: Automation,
  signal?: AbortSignal,
): Promise<PreparedAutomation> {
  const over = new AbortController();
  const end = signal === undefined ? over.signal : AbortSignal.any([signal, over.signal]);
  const rechecks: ((r: Reader) => void)[] = [];
  async function leaf(t: Trigger): Promise<Trigger> {
    if (t.kind !== 'event_source' || t.source.type !== 'registered') return t;
    const { source } = t;
    const found = await findSource(`registered:${source.name}`)?.prepare?.(t, a.delivery.space, end);
    if (found === undefined) return t;
    rechecks.push((r) => found.recheck(r));
    return { ...t, source: { ...source, params: found.params } };
  }
  async function all(): Promise<Automation> {
    const leaves: Trigger[] = [];
    for (const t of leavesOf(a.trigger)) leaves.push(await leaf(t));
    if (rechecks.length === 0) return a;
    const [only = a.trigger] = leaves;
    return { ...a, trigger: a.trigger.kind === 'group' ? { ...a.trigger, any: leaves } : only };
  }
  const late = () => {
    over.abort();
    return new XinuError('timeout', 'its source took too long', { reason: 'timeout' });
  };
  return {
    a: await withDeadline(clock, PREPARE_MS, all(), late),
    recheck: (r) => {
      for (const again of rechecks) again(r);
    },
  };
}
