import type { Labels } from '@xinu/proto';
import { holdsHealth } from '../tools/labels.ts';
import type { AllowedChain, ContextPolicy, DataClass, ModelControl, ModelRef } from '../models/types.ts';

/** Until the spaces have entries of their own (L11): the content of any space but Personal counts as work. */
const classOf = (space: string): DataClass => (space === 'personal' ? 'personal' : 'work');

/** What a provider must be allowed to see to get this context: every space in it, the highest class, and `private`. */
export function contextPolicy(labels: Labels, space: string): ContextPolicy {
  const spaces = [...new Set([space, ...labels.spaces])].sort();
  return {
    spaces,
    dataClass: spaces.some((s) => classOf(s) === 'work') ? 'work' : 'personal',
    private: labels.private,
    health: holdsHealth(labels),
  };
}

/** For the owner, when a context holds one of their health numbers and no model of their own can go on (R-642). */
export const HEALTH_STAYS =
  'This needs numbers from Apple Health. Only a model on your own host may read them, and none can go on now. Ask something else, and any model goes on without them.';

/** The part of the chain that may see it, and the sentence for the owner when there is none (rule 7). */
export function checked(
  allowed: AllowedChain,
  chain: ModelRef[],
  policy: ContextPolicy,
): { chain: ModelRef[]; refusal: string | null } {
  const left = allowed(chain, policy);
  if (left.length > 0) return { chain: left, refusal: null };
  if (policy.health) return { chain: [], refusal: HEALTH_STAYS };
  const what = policy.private ? 'private content' : 'content';
  return { chain: [], refusal: `No model may see ${what} of ${policy.spaces.join(' and ')}.` };
}

/** Those that would be asked now: one that cools off or may not see the context is not among them, while another is. */
export function openNow(
  p: { allowed: () => AllowedChain; control: () => ModelControl | null },
  chain: ModelRef[],
  policy: ContextPolicy,
): ModelRef[] {
  const { chain: left } = checked(p.allowed(), chain, policy);
  const choices = p.control()?.choices(left, policy) ?? [];
  const open = choices.flatMap((c) => (c.skipped === undefined ? [c.ref] : []));
  return open.length > 0 ? open : left;
}
