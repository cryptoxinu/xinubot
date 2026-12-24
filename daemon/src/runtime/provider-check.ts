import type { Labels } from '@xinu/proto';
import type { AllowedChain, ContextPolicy, DataClass, ModelRef } from '../models/types.ts';

/** Until the spaces have entries of their own (L11): the content of any space but Personal counts as work. */
const classOf = (space: string): DataClass => (space === 'personal' ? 'personal' : 'work');

/** What a provider must be allowed to see to get this context: every space in it, the highest class, and `private`. */
export function contextPolicy(labels: Labels, space: string): ContextPolicy {
  const spaces = [...new Set([space, ...labels.spaces])].sort();
  return {
    spaces,
    dataClass: spaces.some((s) => classOf(s) === 'work') ? 'work' : 'personal',
    private: labels.private,
  };
}

/** The part of the chain that may see it, and the sentence for the owner when there is none (rule 7). */
export function checked(
  allowed: AllowedChain,
  chain: ModelRef[],
  policy: ContextPolicy,
): { chain: ModelRef[]; refusal: string | null } {
  const left = allowed(chain, policy);
  if (left.length > 0) return { chain: left, refusal: null };
  const what = policy.private ? 'private content' : 'content';
  return { chain: [], refusal: `No model may see ${what} of ${policy.spaces.join(' and ')}.` };
}
