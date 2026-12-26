import type { Ask } from '../policy/asks.ts';
import { term } from '../policy/asks.ts';
import { handleOf, recipientsOf, sendTargetOf } from '../policy/case.ts';
import type { FloorRule } from '../policy/registries.ts';
import type { ProposedAction } from '../policy/types.ts';
import { isReply } from './facts.ts';

/**
 * When a message needs the owner's signature on exactly that one, in every mode and under every grant (R-104). A reply to
 * exactly the people of its conversation goes as the mode and the grants say. `isNew`: the owner never wrote there.
 */
export const floorsOfSend =
  (isNew: (account: string, handle: string) => boolean): FloorRule =>
  (a) => {
    const target = sendTargetOf(a.target);
    if (target === null) return [];
    const people = recipientsOf(target, []);
    const asks: Ask[] = [];
    if (target.channel === 'text' && people.length > 1) asks.push(term('group'));
    if (target.channel === 'mail' && !isReply(a.target) && people.length > 1)
      asks.push(term('several_people'));
    if (isReply(a.target) && !isItsThread(a, people)) asks.push(term('other_people'));
    // Also where they wrote first: nobody is there to see whom it answers.
    if (a.run?.attended === false && people.some((p) => isNew(p.account, p.handle)))
      asks.push(term('first_contact'));
    return asks;
  };

/** Whoever cannot say who is in a conversation has said that they are others. */
function isItsThread({ threadPeople }: ProposedAction, people: { handle: string }[]): boolean {
  if (threadPeople === undefined) return false;
  const inIt = new Set(threadPeople.map(handleOf));
  return people.length === inIt.size && people.every((p) => inIt.has(p.handle));
}
