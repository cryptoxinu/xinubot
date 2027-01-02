import type { Asked } from '../engine/plans-asked.ts';
import { EXTRA_USE_OPEN, endOf, planDoors, roomNow } from '../models/plan-door.ts';
import { type AccountGroup, type SwitchReason, accountGroup, switchPolicy } from '../models/switch-policy.ts';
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
  /** Those that the run has asked already, the last one first. Empty for what has not begun. */
  asked: readonly Asked[];
  now: number;
}

/**
 * Why a plan or proxy may not stand in for another one of its company that is out, when Automatic looks for a model (R-148). It looks
 * at every plan of the space, also at one that is paused, that nobody is signed in to, or that offers Automatic nothing
 * now: who would take over is compared with who was there before, and not with who is left.
 *
 * They stand in one line, and each is compared only with those before it. So the first takes over from nobody, and stays
 * with the time of its reset when all of them are at their limits. What the run has asked already stands before what it
 * has not, wherever the owner's order has it: a stronger model can lead to the second account first, and then it is the
 * first account that would take over.
 */
export function accountsBefore(o: Parts): (ref: ModelRef) => Out | null {
  const plans = o.control.profiles().filter((p) => accountGroup(p) !== undefined && o.isOfSpace(p));
  const turnOf = (p: ProfileState): number =>
    o.asked.findIndex((x) => x.provider === p.provider && x.profile === p.profile);
  /** When the run last asked a plan of this company. */
  const lastAt = (runtime: AccountGroup | undefined): number =>
    Math.max(
      -1,
      ...plans.flatMap((p) => (accountGroup(p) === runtime ? (o.asked[turnOf(p)]?.at ?? []) : [])),
    );
  /** What the owner has put first since the run last asked, what it has asked, what was put first before that, the others. */
  const rank = (p: ProfileState): [number, number] => {
    const group = accountGroup(p);
    const first = group === undefined ? undefined : o.bounds.firstPlans[group];
    const isFirst = first !== undefined && first.account === p.profile;
    if (isFirst && first.at > lastAt(group)) return [0, 0];
    const turn = turnOf(p);
    return turn >= 0 ? [1, turn] : [isFirst ? 2 : 3, 0];
  };
  const line = plans
    .map((p) => ({ p, rank: rank(p) }))
    .toSorted(({ p: a, rank: x }, { p: b, rank: y }) => x[0] - y[0] || x[1] - y[1] || o.place(a) - o.place(b))
    .map(({ p }) => p);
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
    const at = line.findIndex((p) => p.provider === ref.provider && p.profile === ref.profile);
    const to = line[at];
    if (to === undefined) return null;
    for (const from of line.slice(0, at).filter((p) => accountGroup(p) === accountGroup(to))) {
      const why = whyOut(from, ref.model);
      if (why === null) continue;
      const { policy, reason = '' } = switchPolicy(endOf(from), endOf(to), why, o.bounds.switching);
      if (policy === 'not_allowed') return { why: why === 'limit' ? 'limit' : 'policy', detail: reason };
    }
    return null;
  };
}
