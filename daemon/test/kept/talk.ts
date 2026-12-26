import type { JsonObject } from '@xinu/proto';
import { NOTES } from '../../src/prompt/volatile.ts';
import { item } from '../support/capture-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import type { Talk } from './part.ts';

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** The model uses a tool that it has at hand. */
export const uses = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
/** The same for a tool that is found first. */
export const finds = (name: string, operation: string, args: JsonObject): Turn =>
  uses('tool_call', { op: 'call', name, operation, args });

/** What is remembered stands in the notes, and with it words of the owner from other conversations. */
const REMEMBERED = `${NOTES}, for this message only.`;

/** Plays what the parts say of the newest words of the owner that one of them knows. */
export function plays(talk: Talk): (seen: Seen) => Turn {
  return (seen) => {
    const isOwners = (b: Seen['blocks'][number]): boolean =>
      b.role === 'user' && b.type !== 'tool_result' && b.text?.startsWith(REMEMBERED) !== true;
    const [newest] = Object.entries(talk)
      .map(([said, turns]) => ({
        turns,
        at: seen.blocks.findLastIndex((b) => isOwners(b) && (b.text ?? b.body).includes(said)),
      }))
      .sort((a, b) => b.at - a.at);
    if (newest === undefined || newest.at < 0) return says('All right.');
    const answered = seen.blocks.slice(newest.at + 1).filter((b) => b.type === 'tool_result').length;
    const turn = newest.turns[answered] ?? says('All right.');
    return typeof turn === 'function' ? turn(seen) : turn;
  };
}

/** What the owner says once, and the memory keeps by itself. */
export const TOLD = 'Ilse Brandt is a partner at Fennel Capital.';
/** Answers the reading of memory when it is about those words. */
export const remembers = (seen: Seen): Turn | undefined =>
  seen.tools.length === 0 &&
  seen.blocks.some((b) => /<owner_said>[^]*<\/owner_said>/.exec(b.text ?? '')?.[0].includes(TOLD))
    ? says(
        JSON.stringify({
          items: [item({ subject: 'Ilse Brandt', predicate: 'role', value: 'partner at Fennel Capital' })],
        }),
      )
    : undefined;
