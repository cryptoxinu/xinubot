import type { JsonObject, SendTarget } from '@xinu/proto';
import { type Person, handleOf } from './case.ts';
import { type Where, audienceRule } from './registries.ts';
import type { Audience } from './types.ts';

/** Nobody could tell who gets it, so it counts as a place with others in it. */
const UNKNOWN: Audience = { recipients: [], group: true, public: false };
const person = ({ account, handle }: Person): Person => ({ account, handle: handleOf(handle) });
const inOrder = (all: readonly Person[]): Person[] =>
  [...new Map(all.map(person).map((p) => [JSON.stringify([p.account, p.handle]), p]))]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, p]) => p);

/** Who gets it, as the connector knows them now. Undefined: no rule says anybody, so its target alone does. */
export function audienceNow(w: Where, target: JsonObject): Audience | undefined {
  const rule = audienceRule(w);
  if (rule === undefined) return undefined;
  try {
    const said = rule(structuredClone(target));
    if (said === null) return undefined;
    const { recipients, group, public: isPublic, site, author } = said;
    return {
      ...{ recipients: inOrder(recipients), group, public: isPublic },
      ...(site === undefined ? {} : { site }),
      ...(author === undefined ? {} : { author: { ...author, handle: handleOf(author.handle) } }),
    };
  } catch {
    return UNKNOWN;
  }
}

/** Of a message whose tool has no rule. A conversation of a workspace has others in it unless its name says that it is one person's. */
export const audienceOfSend = (send: SendTarget | null, recipients: readonly Person[]): Audience => ({
  recipients: inOrder(recipients),
  group:
    recipients.length === 0 ||
    (send?.channel === 'slack' && !send.conversation.startsWith('D')) ||
    (send?.channel === 'text' && send.participants.length > 1),
  public: false,
});
