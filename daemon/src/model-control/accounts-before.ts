import { EXTRA_USE_OPEN, endOf, planDoors, roomNow } from '../models/plan-door.ts';
import { type SwitchReason, switchPolicy } from '../models/switch-policy.ts';
import type { ContextPolicy, ModelControl, ModelRef, ProfileState } from '../models/types.ts';
import type { Out } from './automatic.ts';
import type { Bounds } from './bounds.ts';

interface Parts {
  control: Pick<ModelControl, 'profiles' | 'choices'>;
  policy: ContextPolicy;
  bounds: Pick<Bounds, 'switching' | 'firstPlans'>;
  /** Whether the owner lets this space use it, whatever state it is in. */
  isOfSpace: (p: ProfileState) => boolean;
  /** Where the owner's order has it; the lower one is asked first. */
  place: (p: ProfileState) => number;
  now: number;
}

/**
 * Why a plan may not stand in for another one of its company that is out, when Automatic looks for a model (R-148). It looks
 * at every plan of the space, also at one that is paused, that nobody is signed in to, or that offers Automatic nothing
 * now: who would take over is compared with who was there before, and not with who is left. Only those that are asked
 * before this one count: what the owner has put first, then their order. So the first of them takes over from nobody, and
 * stays with the time of its reset when all of them are at their limits.
 */
export function accountsBefore(o: Parts): (ref: ModelRef) => Out | null {
  const all = o.control.profiles();
  const plans = all.filter((p) => p.runtime !== undefined && o.isOfSpace(p));
  const isFirst = (p: ProfileState): boolean =>
    p.runtime !== undefined && o.bounds.firstPlans[p.runtime]?.account === p.profile;
  // One of two always stands before the other, and never both.
  const standsBefore = (a: ProfileState, b: ProfileState): boolean =>
    isFirst(a) || (o.place(a) - o.place(b) || all.indexOf(a) - all.indexOf(b)) < 0;
  /** Why this plan is not asked itself. Null: it can be. */
  const whyOut = (p: ProfileState, model: string): SwitchReason | null => {
    const door = p.runtime === undefined ? undefined : planDoors.get(p.runtime);
    const room = door === undefined ? null : roomNow(door, p.profile, o.now);
    const isFull = p.held?.cause === 'quota' || p.held?.cause === 'limit' || (room?.usedPct ?? 0) >= 100;
    if (isFull) return 'limit';
    if (p.state !== 'ok') return 'unavailable';
    const [seen] = o.control.choices([{ provider: p.provider, model, profile: p.profile }], o.policy);
    return seen?.skipped?.detail === EXTRA_USE_OPEN ? 'unavailable' : null;
  };
  return (ref) => {
    const to = plans.find((p) => p.provider === ref.provider && p.profile === ref.profile);
    if (to === undefined || isFirst(to)) return null;
    for (const from of plans.filter((p) => p.runtime === to.runtime && standsBefore(p, to))) {
      const why = whyOut(from, ref.model);
      if (why === null) continue;
      const { policy, reason = '' } = switchPolicy(endOf(from), endOf(to), why, o.bounds.switching);
      if (policy === 'not_allowed') return { why: why === 'limit' ? 'limit' : 'policy', detail: reason };
    }
    return null;
  };
}
