import type { DraftFact, JsonObject, SlackTarget } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Stated } from '../../voices/stated.ts';
import { accessOf } from './access.ts';
import { lastSeen } from './audience-record.ts';
import { broadcastsIn } from './text.ts';

const people = (n: number, one: string, more: string): string => (n === 1 ? `1 ${one}` : `${n} ${more}`);

/**
 * What the owner has to know of a post before they say yes to it (rules 17, 18 and 21): whom it calls, that another company
 * reads it, that it is the first one there, and how many read it. All of it is of when the conversation was last looked at,
 * which is once more right before a post.
 */
export function slackStated(r: Reader, target: JsonObject, text: string): Stated {
  const { account, conversation } = target as Partial<SlackTarget>;
  const a = account === undefined ? null : findRow(r, account);
  // A draft whose words are purged names no place any more.
  if (a?.kind !== 'slack' || conversation === undefined) return { facts: [] };
  const seen = lastSeen(r, a.id, conversation);
  const place = seen?.place ?? conversation;
  const words = broadcastsIn(text);
  const facts: DraftFact[] = [];
  if (words.length > 0)
    facts.push({
      ...{ kind: 'calls_everyone', place, words },
      text: `${words.join(' and ')} ${words.length === 1 ? 'calls' : 'call'} everyone in ${place}.`,
    });
  if (seen?.isShared === true) {
    const { outsiders: count } = seen;
    facts.push(
      count === 0
        ? { kind: 'other_company', place, text: `${place} is shared with another company.` }
        : {
            ...{ kind: 'other_company', place, count },
            text: `${people(count, 'person from another company reads', 'people from other companies read')} ${place}.`,
          },
    );
  }
  if (accessOf(r, a, conversation) === 'read')
    facts.push({
      ...{ kind: 'first_post', place },
      text: `This is the first post from Xinu Bot in ${place}. It also lets your bots draft and, after your approval, post there from now on.`,
    });
  // Between two people it says nothing new.
  if (seen !== null && seen.kind !== 'dm')
    facts.push({
      ...{ kind: 'readers', place, count: seen.others },
      text: `${people(seen.others, 'other person reads', 'other people read')} ${place}.`,
    });
  return { facts, to: [{ handle: conversation, ...(place === conversation ? {} : { name: place }) }] };
}
