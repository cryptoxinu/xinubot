import type { Json, JsonObject } from '@xinu/proto';

/** Letters of different alphabets in one part of a domain look like a name they are not. */
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Armenian', 'Cherokee', 'Hebrew', 'Arabic', 'Georgian'].map(
  (name) => new RegExp(`\\p{Script=${name}}`, 'u'),
);
/** What is drawn as nothing, turns the order of what follows, or only chooses how the sign before it looks. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u2800]/gu;
/** In a name or a subject a line break begins a line that looks like another field, and a space can look like none. */
const NOT_IN_A_NAME = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}/gu;
/** The one selector that keyboards write by themselves: this sign as a picture. */
export const PICTURE = /(?<=\p{Extended_Pictographic})\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)/gu;
/** Each of these signs but for that selector. */
const UNSEEN = new RegExp(`(?!${PICTURE.source})${HIDDEN.source}`, 'gu');
const PLAIN = new Set(['\n', '\r', '\t']);
const DOMAIN = /[\p{L}\p{N}\p{M}-]+(?:\.[\p{L}\p{N}\p{M}-]+)+/gu;
const HANDLE = /[^\s@<>()[\]",;:]{1,64}@[^\s@<>()[\]",;:]{1,253}/gu;
/** More empty lines than this in a row push what follows out of sight. */
const EMPTY_LINES = 3;
const NAMED = 5;

const codeOf = (c: string): string =>
  `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
const isMixed = (label: string): boolean => SCRIPTS.filter((s) => s.test(label)).length > 1;
const isPlainText = (s: string): boolean => /^[\x20-\x7e]*$/.test(s);

export const holdsUnseen = (text: string): boolean => text.search(UNSEEN) >= 0;
/** The text with a space for each character that nobody sees. */
export const withoutUnseen = (text: string): string => text.replace(UNSEEN, ' ');

/** The text with each such character written out, for words that stand in a sentence of the card. */
export const visible = (words: string): string => words.replace(NOT_IN_A_NAME, (c) => `<${codeOf(c)}>`);

function* stringsIn(v: Json | undefined): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* stringsIn(x);
  else if (typeof v === 'object' && v !== null)
    for (const [key, x] of Object.entries(v)) {
      yield key;
      yield* stringsIn(x);
    }
}

function longestGap(text: string): number {
  let [longest, now] = [0, 0];
  for (const line of text.split(/\r\n|[\n\r]/)) {
    now = line.replace(HIDDEN, '').trim() === '' ? now + 1 : 0;
    longest = Math.max(longest, now);
  }
  return longest;
}

const some = (names: ReadonlySet<string>): string => {
  const shown = [...names].slice(0, NAMED).map(visible).join(', ');
  return names.size > NAMED ? `${shown} and ${names.size - NAMED} more` : shown;
};

/**
 * One line for each kind of character that a reader would not see for what it is (SEC-038). `text`: what is sent.
 * `names`: the target, and the words that a tool or a sender chose.
 */
export function oddCharacters(
  text: string,
  names: { target: JsonObject; words: readonly string[] },
): string[] {
  const hidden = new Map<string, number>();
  const count = (c: string): void => void hidden.set(codeOf(c), (hidden.get(codeOf(c)) ?? 0) + 1);
  for (const [c] of text.replace(PICTURE, '').matchAll(HIDDEN)) if (!PLAIN.has(c)) count(c);
  const strings = [...stringsIn(names.target), ...names.words];
  for (const s of strings) for (const [c] of s.replace(PICTURE, '').matchAll(NOT_IN_A_NAME)) count(c);

  const [mixed, foreign] = [new Set<string>(), new Set<string>()];
  for (const s of [text, ...strings]) {
    for (const [d] of s.matchAll(DOMAIN))
      if (d.split('.').some((label) => isMixed(label) || label.toLowerCase().startsWith('xn--')))
        mixed.add(d);
      else if (!isPlainText(d)) foreign.add(d);
    for (const [h] of s.matchAll(HANDLE)) if (!isPlainText(h)) foreign.add(h);
  }
  const gap = longestGap(text);
  return [
    ...(hidden.size === 0
      ? []
      : [`It holds hidden characters: ${[...hidden].map(([c, n]) => `${c} (${n})`).join(', ')}.`]),
    ...(mixed.size === 0 ? [] : [`Mixes alphabets or is written in code: ${some(mixed)}.`]),
    ...(foreign.size === 0
      ? []
      : [`Holds letters outside a to z, which can look like others: ${some(foreign)}.`]),
    ...(gap > EMPTY_LINES ? [`It holds ${gap} empty lines in a row. Look at what follows them.`] : []),
  ];
}
