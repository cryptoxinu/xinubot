import type { Json, JsonObject, WikiKind } from '@xinu/proto';

/** Of which sources the wiki of a space is kept, as the owner has signed it: an item of the kind `thing_setting`. */
export const WIKI_KEYS = 'wiki.';
export const wikiKey = (space: string): string => `${WIKI_KEYS}${space}`;
/** The space that such a key is about. Null: it is none of these keys. */
export const wikiIn = (key: string): string | null => /^wiki\.(work|personal)$/.exec(key)?.[1] ?? null;

/** Raised whenever `wikiWords` says something else. What was signed before counts no more then. */
const VERSION = 1;
/** In the order in which the sheet names them. */
const WORDS: Readonly<Record<WikiKind, string>> = {
  mail: 'your mail there, from the last 30 days on',
  slack:
    'Slack: what you write, your talks with one person, and what people with a page say where you wrote too',
  telegram: 'Telegram: what you write, and your chats with one person who has a page',
  text: 'your texts with one person who has a page, and what you write in a group',
  event: 'events of your calendar that are over, with people or projects that have a page',
  said: 'what you say to your bots there about somebody or something that has a page',
  added: 'files and web pages that you add yourself',
  found: 'answers of your bots that you add yourself',
};
export const WIKI_KINDS = Object.keys(WORDS) as WikiKind[];

export const wikiValue = (kinds: readonly WikiKind[]): Json => ({
  v: VERSION,
  kinds: WIKI_KINDS.filter((k) => kinds.includes(k)),
});
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Null: this is no such value. */
export function wikiKinds(value: unknown): WikiKind[] | null {
  if (!isObject(value) || Object.keys(value).sort().join() !== 'kinds,v' || value['v'] !== VERSION)
    return null;
  const { kinds } = value;
  if (!Array.isArray(kinds) || kinds.length === 0) return null;
  const known = WIKI_KINDS.filter((k) => kinds.includes(k));
  return known.length === kinds.length ? known : null;
}

/** Whether more is read after this change than before it. */
export function readsMore(before: unknown, after: unknown): boolean {
  const had = wikiKinds(before) ?? [];
  return after !== null && (wikiKinds(after)?.some((k) => !had.includes(k)) ?? true);
}

/** What the owner reads before they sign. `name`: of the space. */
export function wikiWords(name: string, value: Json): string[] | null {
  if (value === null)
    return [
      `The wiki of ${name} is switched off. Its pages can still be read, and nothing is written on them.`,
    ];
  const kinds = wikiKinds(value);
  if (kinds === null) return null;
  return [
    `Your bots keep pages on the people, companies and projects of ${name}, each line with its source.`,
    'A model reads this for it at night, for at most $0.10 a night in all, and the bots of this space read the pages:',
    ...kinds.map((k) => `- ${WORDS[k]}.`),
    'You can correct a line, and take out a line, a source or a page.',
  ];
}
