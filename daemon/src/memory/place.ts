import type { Predicate } from './predicates.ts';
import type { KnownBy, SpaceContext } from './types.ts';

export type About = 'person' | 'bot' | 'work';
/** Words of the owner that name who shall know. */
export type Word = 'only_you' | 'everyone';

export interface Told {
  ctx: Pick<SpaceContext, 'bot' | 'space' | 'threadId'>;
  about: About | undefined;
  subject: string;
  predicate: Predicate | undefined;
  /** By the predicate, a pattern in code or the mark of the model; in doubt true. */
  sensitive: boolean;
  word: Word | undefined;
  /** The owner said "in both spaces". */
  bothSpaces: boolean;
  /** What the owner's `sharing.yaml` says of this kind: `all`, or with the bot that was told. */
  shared: boolean;
}
export interface Place {
  scope: string;
  space: string | null;
  knownTo: string[] | null;
  knownBy: KnownBy;
}

/**
 * Where a thing belongs and who knows it (rule 7). A model says only what it is about; the space is that of the thread.
 * In doubt a thing is known rather than unknown, but a sensitive one stays with the bot that was told.
 */
export function placeOf(t: Told): Place {
  const { bot, space, threadId } = t.ctx;
  const row = { space, knownTo: null, knownBy: 'rule' as const };
  const forAll = t.bothSpaces || (t.predicate?.everywhere === true && t.subject === 'owner');
  if (forAll && !t.sensitive && t.word === undefined) return { ...row, scope: 'owner', space: null };
  const scope = `space:${space}`;
  if (t.word !== undefined)
    return { ...row, scope, knownTo: t.word === 'only_you' ? [bot] : null, knownBy: 'owner' };
  if (t.about === 'bot') return { ...row, scope: `bot:${bot}@${space}` };
  if (t.about === 'work') return { ...row, scope: `thread:${threadId}` };
  return { ...row, scope, knownTo: t.sensitive && !t.shared ? [bot] : null };
}
