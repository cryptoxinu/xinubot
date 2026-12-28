import type { Ask } from '../policy/asks.ts';
import { signature, term } from '../policy/asks.ts';
import { handleOf, recipientsOf, sendTargetOf } from '../policy/case.ts';
import type { FloorRule } from '../policy/registries.ts';
import type { ProposedAction } from '../policy/types.ts';
import { isReply } from './facts.ts';

/**
 * What a message asks in every mode (R-104). A term that the owner signed may answer the first three, and nothing but a
 * signature on that one message a reply to others than its conversation has. A reply to exactly its people goes as the mode
 * and the terms say. `isNew`: the owner never wrote there.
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
    // Everybody reads an answer on X, as they do the post that it answers.
    if (target.channel !== 'x' && isReply(a.target) && !isItsThread(a, people))
      asks.push(signature('other_people'));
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
