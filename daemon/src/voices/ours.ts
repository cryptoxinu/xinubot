import type { Reader } from '../engine/rows.ts';
import { MOST_WORDS, cutTo, nearlySame, wordSet } from './exemplars.ts';
import type { Draft } from './types.ts';

/** Every text that a model wrote for this draft. */
export const allWritten = (d: Draft): string[] => [
  ...new Set([...(d.context.wroteBefore ?? []), d.context.modelText].filter((t) => t !== '')),
];

// A sample is cut, so the texts that it is held against are cut in the same way.
const wordsIn = (text: string): Set<string> => wordSet(cutTo(text, MOST_WORDS));

/**
 * Whether a message that went out under the owner's name is one that a model wrote in this space, sent as it was or
 * nearly so. It shows how a model writes and never how the owner does, however they sent it.
 */
export function ours(r: Reader, space: string): (text: string) => boolean {
  const all = r
    .prepare(
      `SELECT DISTINCT w.value AS text FROM drafts d,
         json_each(json_insert(coalesce(d.context -> 'wroteBefore', '[]'), '$[#]', d.context ->> 'modelText')) w
       WHERE d.space = ? AND w.value <> ''`,
    )
    .all([space])
    .map((row) => wordsIn(String(row['text'])));
  return (text) => {
    const words = wordsIn(text);
    return all.some((w) => nearlySame(w, words));
  };
}
