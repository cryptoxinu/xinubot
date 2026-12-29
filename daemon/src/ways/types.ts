import type { WayArea } from '@xinu/proto';

export type { WayArea };
export const AREAS: readonly WayArea[] = ['scheduling', 'spending', 'priorities', 'tone', 'asking'];

const DAY = 86_400_000;
/** Acts older than this say nothing any more. */
export const LEARNS_FOR = 180 * DAY;
/**
 * In a `WHERE` on `devices`: those on which the owner acted themselves. Of an old phone that they put away it still says how
 * they decide. Of one that they removed as lost, or took their word back from, nothing does.
 */
export const TEACHES = "is_owners = 1 AND lost = 0 AND kind NOT IN ('node', 'cli')";
/** After so long an act counts for half. */
export const HALF_LIFE = 60 * DAY;

/**
 * How the signs of a key become a way. `from`: turned down below a number and taken above it; `until`: the other way
 * round; `pick`: which side they choose; `answer`: whether they say yes or no.
 */
export type Shape = 'from' | 'until' | 'pick' | 'answer';
interface KeyKind {
  area: WayArea;
  shape: Shape;
  /** Sides that are worth no sentence, as they are what everybody does. */
  dull?: readonly string[];
}
/** All that can be concluded of the owner. There is no key for anything else (R-695, point 4). */
export const KEYS = {
  start: { area: 'scheduling', shape: 'from' },
  end: { area: 'scheduling', shape: 'until' },
  /** With the number of the day behind a colon, from 1 for Monday. */
  day: { area: 'scheduling', shape: 'answer', dull: ['yes'] },
  length: { area: 'scheduling', shape: 'pick' },
  meets: { area: 'scheduling', shape: 'answer' },
  /** With the currency behind a colon. */
  amount: { area: 'spending', shape: 'until' },
  price: { area: 'spending', shape: 'pick' },
  speed: { area: 'priorities', shape: 'pick' },
  left: { area: 'priorities', shape: 'answer', dull: ['yes'] },
  words: { area: 'tone', shape: 'pick', dull: ['same'] },
  /** With the operation behind a colon. */
  do: { area: 'asking', shape: 'answer' },
  each: { area: 'asking', shape: 'answer', dull: ['no'] },
  /** With the kind of the suggestion behind a colon. */
  suggest: { area: 'asking', shape: 'answer' },
  takes: { area: 'asking', shape: 'answer', dull: ['no'] },
  /** What only the owner says of themselves, in the first talk or on the page. */
  gaps: { area: 'scheduling', shape: 'pick' },
  first: { area: 'priorities', shape: 'pick' },
  waits: { area: 'priorities', shape: 'pick' },
  always: { area: 'asking', shape: 'pick' },
  unsure: { area: 'asking', shape: 'pick' },
  /** With a risk and a kind of order behind a colon: a bot has said it once, and the owner knows it (R-699, point 6). */
  risk: { area: 'asking', shape: 'pick' },
} as const satisfies Record<string, KeyKind>;
export type Name = keyof typeof KEYS;

/** A key as it is written: `day:5`, `speed@ent_…`. */
export interface Key {
  name: Name;
  /** The day, the currency, the operation or the kind. */
  part?: string;
  person?: string;
}
export const keyText = ({ name, part, person }: Key): string =>
  `${name}${part === undefined ? '' : `:${part}`}${person === undefined ? '' : `@${person}`}`;
const WRITTEN = /^([a-z]+)(?::([\p{L}\p{N}_.]{1,60}))?(?:@(ent_[0-9A-Z]{1,40}))?$/iu;
/** Null for words that are no key of ours. */
export function keyIn(text: string): Key | null {
  const [, name = '', part, person] = WRITTEN.exec(text) ?? [];
  if (!Object.hasOwn(KEYS, name)) return null;
  return {
    name: name as Name,
    ...(part === undefined ? {} : { part }),
    ...(person === undefined ? {} : { person }),
  };
}
export const kindOf = (k: Pick<Key, 'name'>): KeyKind => KEYS[k.name];
export const areaOf = (k: Pick<Key, 'name'>): WayArea => KEYS[k.name].area;

/** One act of the owner that says something about one key. */
export interface Sign {
  key: Key;
  /** What they chose, or `yes` and `no`. */
  side: string;
  /** Minutes of the day, or an amount. Only of a key with a limit. */
  n?: number;
  at: number;
  /** Below 1 for an act that says it only by the way, as an option that they did not take. */
  weight?: number;
  /** The row that holds the act, and the chat in which it was. */
  ref: string;
  threadId?: string;
}

export interface Way {
  key: Key;
  side: string;
  /** Where the limit lies, of a key with one. */
  limit?: number;
  /** So many of so many acts say it. */
  n: number;
  of: number;
  /** How much they weigh today. */
  weight: number;
  sure: 'sure' | 'likely';
  lastAt: number;
}
/** What the owner says of it themselves: a row of memory. */
export interface Said {
  key: Key;
  factId: string;
  text: string;
  at: number;
  sensitive?: true;
}
/** Acts that go two ways, or against what the owner has said. */
export interface Split {
  key: Key;
  sides: readonly [string, string];
  against?: Said;
  threadId?: string;
  at: number;
}
