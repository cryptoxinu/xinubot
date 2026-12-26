import type { JsonObject } from '@xinu/proto';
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

/** Plays what the parts say of the newest words of the owner that one of them knows. */
export function plays(talk: Talk): (seen: Seen) => Turn {
  return (seen) => {
    const isOwners = (b: Seen['blocks'][number]): boolean => b.role === 'user' && b.type !== 'tool_result';
    const [newest] = Object.entries(talk)
      .map(([said, turns]) => ({
        turns,
        at: seen.blocks.findLastIndex((b) => isOwners(b) && (b.text ?? b.body).includes(said)),
      }))
      .sort((a, b) => b.at - a.at);
    if (newest === undefined || newest.at < 0) return says('All right.');
    const answered = seen.blocks.slice(newest.at + 1).filter((b) => b.type === 'tool_result').length;
    return newest.turns[answered] ?? says('All right.');
  };
}
