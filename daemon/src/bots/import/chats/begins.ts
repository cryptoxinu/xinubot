import type { Reader } from '../../../engine/rows.ts';
import { digests } from '../../../memory/tombstones.ts';
import { isShort, shortOf } from './gone.ts';
import { Reach } from './reach.ts';
import type { OldMessage } from './recognise.ts';

/*
 * A conversation without an id and a time is known by where it stood. A folder that is called something else would bring it
 * back after a purge, so the purge also writes down how it began, without the place. The same conversation can be longer
 * or shorter in another export, so there is a digest after each of these steps, and two are held against each other at the
 * last step that both of them have reached.
 */

/** After so many messages. */
const STEPS = [1, 2, 3, 4, 8, 16, 32, 64, 128, 256, 512, 1_024];
export const stepsIn = (count: number): number => STEPS.filter((n) => n <= count).length;

/** How it begins, after each step. `place`: what else tells it from others, such as its space and its day. */
export function beginsOf(r: Reader, place: string, said: readonly OldMessage[]): string[] {
  const keyed = digests(r);
  const read = new Reach(said);
  return STEPS.slice(0, stepsIn(said.length)).map((n) =>
    shortOf(keyed(`begins ${place} ${n} ${read.to(n).plain}`)),
  );
}

type Keyed = (text: string) => string;
/** It ended at this step, or before the next one. */
const ended = (keyed: Keyed, begins: string): string => shortOf(keyed(`ended ${begins}`));
/** It went on past the next one. */
const wentOn = (keyed: Keyed, begins: string): string => shortOf(keyed(`went on ${begins}`));

/** Under which short names one is remembered that is removed, beside its key. */
function namesOfGone(r: Reader, begins: readonly string[]): string[] {
  const keyed = digests(r);
  return begins.map((b, n) => (n === begins.length - 1 ? ended : wentOn)(keyed, b));
}
/** Which of these names say that this one was removed: a shorter state of it, the same one, or a longer one. */
export function namesToAsk(r: Reader, begins: readonly string[]): string[] {
  const keyed = digests(r);
  const last = begins.at(-1);
  return last === undefined ? [] : [...begins.map((b) => ended(keyed, b)), wentOn(keyed, last)];
}
/** What a purge can have written down of this conversation: the short form of its key, and how it begins. */
export const namesOf = (r: Reader, c: { key: string; begins?: readonly string[] }): string[] => [
  shortOf(c.key),
  ...namesToAsk(r, c.begins ?? []),
];
/**
 * The same in one word for a report, which has no room for all of them: of one that is known by where it stood the names
 * for the state that it has in this file, and for a longer one.
 */
export function talkOf(r: Reader, { key, begins = [] }: { key: string; begins?: readonly string[] }): string {
  return [shortOf(key), ...namesToAsk(r, begins).slice(-2)].join('.');
}
/** Whether one of these names stands in such a word. */
export const isOneOf = (names: ReadonlySet<string>, talk: string): boolean =>
  talk.split('.').some((name) => names.has(name));
/**
 * Of these conversations, by the short form of their keys: the other names under which a purge remembers them. One that is
 * known by its id has none.
 */
export function namesByKey(r: Reader, chats: readonly string[]): Map<string, string[]> {
  const row = r.prepare("SELECT said_begins FROM import_items WHERE key >= ?1 AND key < ?1 || 'g' LIMIT 1");
  return new Map(
    [...new Set(chats)].filter(isShort).map((chat) => {
      const begins = row.get([chat])?.['said_begins'];
      return [chat, typeof begins === 'string' ? namesOfGone(r, JSON.parse(begins) as string[]) : []];
    }),
  );
}
