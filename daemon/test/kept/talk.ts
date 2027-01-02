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
/** Two things that the owner says of one person, one after the other. No model says whether the second ends the first. */
export const SAID_TWICE = ['Omar Dell is a harbour pilot.', 'Omar Dell is a diving instructor.'] as const;
const ITEMS: Readonly<Record<string, JsonObject>> = {
  [TOLD]: item({ subject: 'Ilse Brandt', predicate: 'role', value: 'partner at Fennel Capital' }),
  [SAID_TWICE[0]]: item({ subject: 'Omar Dell', predicate: 'role', value: 'harbour pilot' }),
  [SAID_TWICE[1]]: item({ subject: 'Omar Dell', predicate: 'role', value: 'diving instructor' }),
};
/** Answers the reading of memory when it is about those words. */
export function remembers(seen: Seen): Turn | undefined {
  if (seen.tools.length > 0) return undefined;
  const read = seen.blocks
    .flatMap((b) => /<owner_said>[^]*<\/owner_said>/.exec(b.text ?? '') ?? [])
    .join('\n');
  const items = Object.entries(ITEMS).flatMap(([words, it]) => (read.includes(words) ? [it] : []));
  return items.length === 0 ? undefined : says(JSON.stringify({ items }));
}
