import type { Json } from '@xinu/proto';
import type { DiffLine } from '../../documents/edits.ts';
import { MOST_LINES } from '../../documents/verify.ts';

/** Words of a card that asks for a change of a document or of a sheet online. */

const MOST_OF_A_VALUE = 300;
const ADDRESS = /\b(?:https?:\/\/|www\.)[^\s"'<>)\]]+/gi;
export const cut = (text: string): string =>
  text.length <= MOST_OF_A_VALUE ? text : `${text.slice(0, MOST_OF_A_VALUE)}…`;
const shownAs = (text: string): string => (text === '' ? '(empty)' : cut(text));

/** Old and new, cell by cell. `count`: how many there are in all. */
export function inLines(lines: readonly DiffLine[], count: number): string[] {
  const rest = count - Math.min(lines.length, MOST_LINES);
  return [
    ...lines.slice(0, MOST_LINES).map((l) => {
      const named = [l.row, l.column].filter((x) => x !== undefined).join(', ');
      const after = l.derived === undefined ? shownAs(l.after) : 'worked out anew when the file is opened';
      return `${l.sheet} ${l.ref}${named === '' ? '' : ` (${named})`}: ${shownAs(l.before)} → ${after}`;
    }),
    ...(rest > 0 ? [`and ${rest} more`] : []),
  ];
}
export const listed = (all: Json | undefined, says: string): string[] =>
  Array.isArray(all) && all.length > 0
    ? ['', says, ...all.map((x) => `- ${typeof x === 'string' ? x : JSON.stringify(x)}`)]
    : [];
export function addressesIn(texts: readonly string[]): string[] {
  const all = [...new Set(texts.flatMap((x) => x.match(ADDRESS) ?? []))];
  return all.length === 0 ? [] : ['', 'Addresses in it:', ...all.slice(0, 50).map((x) => `- ${shownAs(x)}`)];
}

const MOST_WORDS = 48_000;
/** A card holds 64 KB. What is cut off is said. */
export function onCard(words: readonly string[]): string {
  let size = 0;
  const fits = words.filter((line) => (size += Buffer.byteLength(line) + 1) <= MOST_WORDS);
  return [...fits, ...(fits.length < words.length ? ['… and more, which does not fit here'] : [])].join('\n');
}
