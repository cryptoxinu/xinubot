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
}
export interface SeenFile {
  chats: readonly SeenChat[];
  /** So many more of them, the oldest ones, had no room. */
  beyond: number;
}
/** Each file in which conversations may stand by its path, also one without any. */
export type Counted = ReadonlyMap<string, SeenFile>;
export const NOTHING_SEEN: SeenFile = { chats: [], beyond: 0 };

type Written = Record<string, { chats: [string, number, string, string][]; beyond: number }>;
export const asCounted = (counted: Counted): JsonObject => ({
  counted: Object.fromEntries(
    [...counted].map(([path, { chats, beyond }]) => [
      path,
      { chats: chats.map((c) => [c.key, c.count, c.digest, c.name]), beyond },
    ]),
  ),
});
/** Null: nobody has written down what was seen. */
export function countedIn({ counted }: JsonObject): Counted | null {
  if (counted === undefined) return null;
  return new Map(
    Object.entries(counted as Written).map(([path, { chats, beyond }]) => [
      path,
      { chats: chats.map(([key, count, digest, name]) => ({ key, count, digest, name })), beyond },
    ]),
  );
}
export const keysIn = (counted: Counted): string[] =>
  [...counted.values()].flatMap((f) => f.chats.map((c) => c.key));

const MOST_NAME = 60;
export const nameOf = ({ id = '' }: OldChat): string =>
  id.length <= MOST_NAME ? id : `${id.slice(0, MOST_NAME)}…`;
/** So many conversations of one file are named beside each other. */
const MOST_NAMES = 20;
/** `: "a", "b" and 3 more`, or nothing when the file has no names for them. */
function named(names: readonly string[]): string {
  const known = names.filter((n) => n !== '');
  if (known.length === 0) return '';
  const more = names.length - Math.min(known.length, MOST_NAMES);
  const some = known.slice(0, MOST_NAMES).map((n) => JSON.stringify(n));
  return `: ${some.join(', ')}${more === 0 ? '' : ` and ${more} more`}`;
}
export const several = (n: number): string => (n === 1 ? 'one conversation' : `${n} conversations`);

export interface Matched<C> {
  /** Those that were counted, up to where they went then, and those of which nothing is to be kept. */
  keep: C[];
  /** What the report says of the others. */
  notes: string[];
  /** So many are new, are not what they were, or have gone on. Only a new look at the folder brings those. */
  since: number;
  /** So many of them stayed out. */
  leftOut: number;
  /** So many that were counted are not in the file any more. */
  missing: number;
}
/**
 * Holds what a file has now against what was counted in it. `lacks`: whether something of the first `count` messages is
 * still to be kept. What is here already, or was removed, is no loss, whatever has become of the file.
 */
export function matched<C extends OldChat & { key: string }>(
  seen: SeenFile,
  now: readonly C[],
  o: { digestOf: (said: readonly OldMessage[]) => string; lacks: (key: string, count: number) => boolean },
): Matched<C> {
  const left = new Map(seen.chats.map((c) => [c.key, c]));
  const keep: C[] = [];
  const [later, other, longer]: [string[], string[], string[]] = [[], [], []];
  for (const c of now) {
    const was = left.get(c.key);
    left.delete(c.key);
    if (was === undefined) {
      if (o.lacks(c.key, c.said.length)) later.push(nameOf(c));
      else keep.push(c);
      continue;
    }
    const said = c.said.slice(0, was.count);
    const isSame = said.length === was.count && o.digestOf(said) === was.digest;
    if (!isSame && o.lacks(was.key, was.count)) {
      other.push(nameOf(c));
      continue;
    }
    if (isSame && c.said.length > was.count) longer.push(nameOf(c));
    keep.push({ ...c, said });
  }
  // The oldest ones, which had no room when they were counted either.
  const fresh = later.slice(0, Math.max(0, later.length - seen.beyond));
  const missing = [...left.values()].filter((c) => o.lacks(c.key, c.count)).map((c) => c.name);
  const total = seen.chats.length;
  const notes = [
    ...(missing.length === 0
      ? []
      : [
          `there were ${total} in it when they were counted, and it lacks ${missing.length}${named(missing)}`,
        ]),
    ...(other.length === 0
      ? []
      : [`${several(other.length)} left out, not the same as when they were counted${named(other)}`]),
    ...(fresh.length === 0
      ? []
      : [`${several(fresh.length)} left out, new since they were counted${named(fresh)}`]),
    ...(longer.length === 0
      ? []
      : [
          `more has come in ${several(longer.length)} since they were counted, and a new import brings it${named(longer)}`,
        ]),
  ];
  return {
    ...{ keep, notes, missing: missing.length },
    ...{ since: other.length + fresh.length + longer.length, leftOut: other.length + fresh.length },
  };
}
