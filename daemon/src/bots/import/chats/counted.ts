import type { JsonObject } from '@xinu/proto';
import type { OldChat, OldMessage } from './recognise.ts';

/*
 * What the first import has seen of the conversations of a folder, for the one after the tap (R-603): what the owner has
 * looked at is what is kept. It stands in what names the folder, and goes with it.
 */

/** One conversation: its key, how many messages it had, and a digest of them. */
export interface SeenChat {
  key: string;
  count: number;
  digest: string;
  /** What the file calls it. */
  name: string;
  /** How it begins, of one that is known by where it stands (`begins.ts`). */
  begins?: readonly string[];
}
export interface SeenFile {
  chats: readonly SeenChat[];
  /** Total left out. Older counts recorded only those that had no room. */
  beyond: number;
  /** Of those left out, how many could not be matched safely to earlier deletions. */
  omitted?: number;
  unchecked?: true;
}
/** Each file in which conversations may stand by its path, also one without any. */
export type Counted = ReadonlyMap<string, SeenFile>;
export const NOTHING_SEEN: SeenFile = { chats: [], beyond: 0 };

type Line = [key: string, count: number, digest: string, name: string, begins?: readonly string[]];
type Written = Record<string, Omit<SeenFile, 'chats'> & { chats: Line[] }>;
export const asCounted = (counted: Counted): JsonObject => ({
  counted: Object.fromEntries(
    [...counted].map(([path, { chats, beyond, omitted, unchecked }]) => [
      path,
      {
        chats: chats.map((c) => [
          c.key,
          c.count,
          c.digest,
          c.name,
          ...(c.begins === undefined ? [] : [[...c.begins]]),
        ]),
        beyond,
        ...(omitted ? { omitted } : {}),
        ...(unchecked ? { unchecked } : {}),
      },
    ]),
  ),
});
/** Null: nobody has written down what was seen. */
export function countedIn({ counted }: JsonObject): Counted | null {
  if (counted === undefined) return null;
  return new Map(
    Object.entries(counted as Written).map(([path, { chats, beyond, omitted, unchecked }]) => [
      path,
      {
        chats: chats.map(([key, count, digest, name, begins]) => ({
          ...{ key, count, digest, name },
          ...(begins === undefined ? {} : { begins }),
        })),
        beyond,
        ...(omitted ? { omitted } : {}),
        ...(unchecked ? { unchecked } : {}),
      },
    ]),
  );
}
export const chatsOf = (counted: Counted): SeenChat[] => [...counted.values()].flatMap((f) => f.chats);

/** So many conversations of one file are named beside each other. */
const MOST_NAMES = 20;
type WithName = Pick<SeenChat, 'key' | 'name' | 'begins'>;
/** Those of them that `named` names. */
export const shownOf = <C extends WithName>(all: readonly C[]): C[] =>
  all.filter((c) => c.name !== '').slice(0, MOST_NAMES);
/** `: "a", "b" and 3 more`, or nothing when the file has no names for them. */
export function named(all: readonly WithName[]): string {
  const shown = shownOf(all).map((c) => JSON.stringify(c.name));
  const more = all.length - shown.length;
  return shown.length === 0 ? '' : `: ${shown.join(', ')}${more === 0 ? '' : ` and ${more} more`}`;
}
export const several = (n: number): string => (n === 1 ? 'one conversation' : `${n} conversations`);
/** An older or another state of what is here. Nothing of it can be put behind that. */
export const notAsHere = (n: number): string =>
  `${several(n)} left out, not the same as what is here of ${n === 1 ? 'it' : 'them'}`;

export interface Matched<C> {
  /** Those that were counted, up to where they went then, and those of which nothing is to be kept. */
  keep: C[];
  /** What the report says of the others. */
  notes: string[];
  /** The conversations that these notes name. */
  named: WithName[];
  /** So many are new, are not what they were, or have gone on. Only a new look at the folder brings those. */
  since: number;
  /** So many of them stayed out. */
  leftOut: number;
  /** So many that were counted are not in the file any more. */
  missing: number;
}
/**
 * Holds what a file has now against what was counted in it. `lacks`: whether something of the first `count` messages is
 * still to be kept. What is here already, or was removed, is no loss, whatever has become of the file. `isOther`: whether
 * something else is here than what the file has at the same places.
 */
export function matched<C extends OldChat & WithName>(
  seen: SeenFile,
  now: readonly C[],
  o: {
    digestOf: (said: readonly OldMessage[]) => string;
    lacks: (c: Pick<SeenChat, 'key' | 'count' | 'begins'>) => boolean;
    isOther: (c: C) => boolean;
  },
): Matched<C> {
  const left = new Map(seen.chats.map((c) => [c.key, c]));
  const keep: C[] = [];
  const [apart, later, other, longer]: [C[], C[], C[], C[]] = [[], [], [], []];
  for (const c of now) {
    const was = left.get(c.key);
    left.delete(c.key);
    if (o.isOther(c)) {
      apart.push(c);
      continue;
    }
    if (was === undefined) {
      if (o.lacks({ key: c.key, count: c.said.length })) later.push(c);
      else keep.push(c);
      continue;
    }
    const said = c.said.slice(0, was.count);
    const isSame = said.length === was.count && o.digestOf(said) === was.digest;
    if (!isSame && o.lacks(was)) {
      other.push(c);
      continue;
    }
    if (isSame && c.said.length > was.count) longer.push(c);
    keep.push({ ...c, said });
  }
  // The oldest ones, which had no room when they were counted either.
  const fresh = later.slice(0, Math.max(0, later.length - (seen.beyond - (seen.omitted ?? 0))));
  const missing = [...left.values()].filter((c) => o.lacks(c));
  const total = seen.chats.length;
  const note = (some: readonly WithName[], words: string): string[] =>
    some.length === 0 ? [] : [`${words}${named(some)}`];
  const notes = [
    ...note(missing, `there were ${total} in it when they were counted, and it lacks ${missing.length}`),
    ...note(apart, notAsHere(apart.length)),
    ...note(other, `${several(other.length)} left out, not the same as when they were counted`),
    ...note(fresh, `${several(fresh.length)} left out, new since they were counted`),
    ...note(
      longer,
      `more has come in ${several(longer.length)} since they were counted, and a new import brings it`,
    ),
  ];
  return {
    ...{ keep, notes, missing: missing.length },
    named: [missing, apart, other, fresh, longer].flatMap((some: readonly WithName[]) => shownOf(some)),
    since: other.length + fresh.length + longer.length,
    leftOut: apart.length + other.length + fresh.length,
  };
}
