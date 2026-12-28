import type { Draft, NoGrant } from './types.ts';

/** What a voice needs before anything goes out in it without the owner's tap (contracts, section 11). */
export const ENOUGH_EXEMPLARS = 5;

type Known = Pick<Draft, 'lint' | 'channel'> & {
  context: Pick<Draft['context'], 'accepted' | 'flags' | 'mayHaveGone'>;
};
/** The first reason why nothing but the owner's own Send may send this draft (R-119). Null: a grant may. */
export function grantMaySend(d: Known): NoGrant | null {
  const has = (flag: Draft['context']['flags'][number]): boolean => d.context.flags.includes(flag);
  // Everybody reads a post, so the owner sees each one, whatever they signed for messages (rule 13.27).
  if (d.channel === 'x') return 'public';
  // The mail asks for its answers at another address than its sender's. The owner sees that every time (R-601).
  if (has('answers_elsewhere')) return 'answers_elsewhere';
  // Only a text from outside has named somebody who gets it.
  if (has('from_outside')) return 'from_outside';
  // Nobody but the owner can look whether it went after the backup was made.
  if (d.context.mayHaveGone === true) return 'may_have_gone';
  if (!d.lint.firstPass) return 'lint';
  if (d.context.accepted < ENOUGH_EXEMPLARS) return 'exemplars';
  if (has('other_language')) return 'language';
  if (has('claim_open')) return 'claim';
  if (has('same_person')) return 'same_person';
  return has('other_draft') ? 'other_draft' : null;
}
