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

/** A card holds 64 KB. */
const MOST_WORDS = 48_000;
const MOST_WARNINGS = 24_000;
const sizeOf = (lines: readonly string[]): number =>
  lines.reduce((n, line) => n + Buffer.byteLength(line) + 1, 0);
/** What fits, and that something is cut off where it is. */
function within(lines: readonly string[], most: number): string[] {
  let size = 0;
  const fits = lines.filter((line) => (size += Buffer.byteLength(line) + 1) <= most);
  return fits.length < lines.length ? [...fits, '… and more, which does not fit here'] : fits;
}
/** Each group has its share of the place, and what one leaves goes to those after it, so that none pushes another out. */
function eachWithin(groups: readonly (readonly string[])[], most: number): string[] {
  const full = groups.filter((g) => g.length > 0);
  let rest = most;
  return full.flatMap((group, i) => {
    const fits = within(group, rest / (full.length - i));
    rest -= sizeOf(fits);
    return fits;
  });
}
/**
 * The words of a card. `what` is cut first, for the warnings and the end, which says what Undo can do, matter most on a
 * long one. `warnings`: in groups, each with its heading, those on what leads outside first.
 */
export function onCard(o: {
  head: readonly string[];
  what: readonly string[];
  warnings: readonly (readonly string[])[];
  end?: readonly string[];
}): string {
  const { head, end = [] } = o;
  const warnings = eachWithin(o.warnings, MOST_WARNINGS);
  const what = within(o.what, MOST_WORDS - sizeOf([...head, ...warnings, ...end]));
  return [...head, ...what, ...warnings, ...end].join('\n');
}
