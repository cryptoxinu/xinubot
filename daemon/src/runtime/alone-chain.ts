import type { Choice, ModelControl, ModelRef } from '../models/types.ts';
import { NONE } from '../tools/labels.ts';
import { unique } from './context.ts';
import { contextPolicy } from './provider-check.ts';

type Control = Pick<ModelControl, 'profiles' | 'choices'> | null;

/**
 * Of the sign-ins of one provider the first that this space may use; with none, the first at all, so that its refusal is
 * told. That one can be paused: what stands behind it is refused because it may be the same account (R-148), and without
 * it nobody would see that. Undefined: all of them are paused.
 */
export const firstInUse = (all: readonly Choice[]): ModelRef | undefined => {
  const inUse = all.filter((c) => c.skipped?.why !== 'paused');
  return inUse.length === 0 ? undefined : (inUse.find((c) => c.skipped?.why !== 'policy') ?? all[0])?.ref;
};
/** Each with the sign-in that this space may use. */
export const withSignIns = (control: Control, chain: readonly ModelRef[], space: string): ModelRef[] => {
  const policy = contextPolicy(NONE, space);
  return chain.map((r) =>
    r.profile === undefined ? (firstInUse(control?.choices([r], policy) ?? []) ?? r) : r,
  );
};
/**
 * What nobody waits for draws on the owner's plan only where a signed leave covers it (R-637, changing R-157). Every
 * other plan sign-in is left out, and all of them when nobody says what is covered.
 */
export const withoutPlans = (
  control: Control,
  chain: readonly ModelRef[],
  isCovered: (account: string) => boolean = () => false,
): ModelRef[] => {
  const plans = new Set(
    (control?.profiles() ?? [])
      .filter((x) => x.kind === 'plan_login')
      .map((x) => `${x.provider}\n${x.profile}`),
  );
  return chain.filter(
    (ref) => !plans.has(`${ref.provider}\n${ref.profile ?? ''}`) || isCovered(ref.profile ?? ''),
  );
};
/**
 * Who is asked when nobody waits for the answer: those that the work names itself, and then those that were chosen for
 * its bot. A run asks in this order, and the sheet that the owner signs names them in it.
 */
export const aloneChain = (
  control: Control,
  own: readonly ModelRef[],
  found: readonly ModelRef[],
  isCovered?: (account: string) => boolean,
): ModelRef[] => withoutPlans(control, unique([...own, ...found]), isCovered);
