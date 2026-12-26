import { put } from '../redact/edits.ts';
import { mayFollow } from './followup.ts';
import { KINDS, isSecretField } from './kinds.ts';
import { type Before, type Found, mayHold, recognise, signInCodes } from './recognise.ts';
import { atMost } from './text.ts';

/*
 * The owner's words that become no item: the name of a thread or of a file, and what is typed and not sent yet. No value
 * of them is kept, so there is nothing to seal.
 */

/** Whether the owner has put these words back where they stand. */
type IsKept = (text: string, at: { start: number; end: number }) => boolean;
const never: IsKept = () => false;

/** What may not stay in the clear, each with what stands there instead: "a password". */
function secretParts(text: string, isKept: IsKept = never): { start: number; end: number; text: string }[] {
  const found = recognise(text)
    .filter((f: Found) => isSecretField(f.kind, f.field) && !isKept(text, f))
    .map(({ start, end, kind }) => ({ start, end, text: KINDS[kind].short }));
  const codes = signInCodes(text)
    .filter((c) => !found.some((f) => f.start < c.end && c.start < f.end))
    .map((c) => ({ ...c, text: KINDS.code.short }));
  return [...found, ...codes];
}

/** The name of a thread as it is stored: what the vault would take out of a message is named and not kept. */
export function titleInShort(title: string, longest: number): string {
  return atMost(put(title, secretParts(title), []).text, longest);
}

/** Whether a text that no vault reads holds what may not stay in the clear. */
export const holdsSecret = (text: string): boolean => secretParts(text).length > 0;

/** Where the ending of a file's name begins. */
const endingAt = (name: string): number =>
  /(?:\.\p{L}[\p{L}\d]{0,7}){1,2}$/u.exec(name)?.index ?? name.length;

/** The same for the name of a file, where `_` and `-` stand between the words. Its ending stays. */
export function fileNameInShort(name: string, longest: number): string {
  const at = endingAt(name);
  const [stem, ending] = [name.slice(0, at), name.slice(at)];
  const asWords = stem.replace(/_/g, ' ').replace(/(?<=\p{L})-|-(?=\p{L})/gu, ' ');
  const parts = [...secretParts(asWords), ...secretParts(stem)].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );
  // What both readings found is replaced once, over its whole length.
  const whole: typeof parts = [];
  for (const p of parts) {
    const last = whole.at(-1);
    if (last !== undefined && p.start < last.end) last.end = Math.max(last.end, p.end);
    else whole.push({ ...p });
  }
  return atMost(put(stem, whole, []).text, longest - ending.length) + ending;
}

/** The figures of a card that is still being typed: too few of them for the rule that knows a card. */
const LONG_NUMBER = /(?<![+\d])\d(?:[ -]?\d){11}/;

/**
 * Whether unsent text stays on the device where it is typed (SEC-322). It is read at each pause, so half a password
 * comes by before the whole one does: what only looks like the beginning of a value counts as well. `before`: what the
 * owner's message before it leaves open. The price of a wrong yes is that the other device does not show the text.
 */
export function staysOnDevice(
  text: string,
  names: readonly string[],
  isKept: IsKept,
  before?: Before,
): boolean {
  const holds = (words: string): boolean =>
    secretParts(words, isKept).length > 0 ||
    (!isKept(words, { start: 0, end: words.length }) && (mayHold(words) || LONG_NUMBER.test(words)));
  const follows = (): boolean =>
    before !== undefined &&
    !isKept(text, { start: 0, end: text.length }) &&
    (mayFollow(text, before) || recognise(text, before).some((f) => isSecretField(f.kind, f.field)));
  return holds(text) || follows() || names.some((name) => fileNameInShort(name, name.length) !== name);
}
