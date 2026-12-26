import { XinuError } from '../../errors.ts';
import { type KnownTask, sentencesIn } from '../route/read.ts';
import type { TeachAsk } from './kinds.ts';

// What a call of `skill.teach` may name, held against what is there. The paid check of the models asks the same (TD-19).

/** Refuses a task that this bot does not have. */
export function holdsTask({ task }: Pick<TeachAsk, 'task'>, tasks: readonly Pick<KnownTask, 'name'>[]): void {
  if (task !== undefined && !tasks.some((t) => t.name === task))
    throw new XinuError('not_found', 'this bot has no task of that name');
}

/** The sentences of a message. Refuses a number that none of them has. */
export function sentencesAsked(words: string, sentence?: number): { start: number; end: number }[] {
  const all = sentencesIn(words);
  if (sentence !== undefined && all[sentence - 1] === undefined)
    throw new XinuError('invalid_argument', `that message has ${all.length} sentences`);
  return all;
}
