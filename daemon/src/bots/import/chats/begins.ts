import type { Reader } from '../../../engine/rows.ts';
import { digests } from '../../../memory/tombstones.ts';
import { isShort, shortOf } from './gone.ts';
import { Reach } from './reach.ts';
import type { OldChat, OldMessage } from './recognise.ts';

/*
 * The file, the day in its name and the order of two conversations with the same id can all change. A purge also
 * remembers the opening messages. The same conversation can be longer or shorter in another export, so compare
 * the two at the last step that both have reached.
 */

const STEPS = [1, 2, 3, 4, 8, 16, 32, 64, 128, 256, 512, 1_024];
export const stepsIn = (count: number): number => STEPS.filter((n) => n <= count).length;

type Keyed = (text: string) => string;
/** The digest from 0162 covers even a message that was later blanked or had a value taken out. */
const original = (keyed: Keyed, space: string, digest: string): string =>
  shortOf(keyed(`original ${space} ${digest}`));

/** The rows kept before 0176 have the speakers and words but neither the id nor the original timestamp strings. */
function fromWords(keyed: Keyed, space: string, said: readonly OldMessage[]): string[] {
  const words = new Reach(said.slice(0, STEPS.at(-1)).map(({ who, text }) => ({ who, text, at: null })));
  return STEPS.slice(0, stepsIn(words.said.length)).map((n) =>
    shortOf(keyed(`words ${space} ${n} ${words.to(n).plain}`)),
  );
}

/**
 * One entry per step. Before the colon are the marks a purge writes, including the dated form for older lists.
 * After it is a lookup only: never discard an id or a time we actually know when recording a purge.
 */
export function beginsOf(r: Reader, space: string, { id, said }: OldChat, day?: string): string[] {
  const keyed = digests(r);
  const read = new Reach(said);
  const words = fromWords(keyed, space, said);
  const days = day !== undefined && said[0]?.on === undefined ? [null, day] : [null];
  const places = days.map((d) => JSON.stringify([space, id ?? null, d]));
  return STEPS.slice(0, stepsIn(said.length)).map((n, index) => {
    const digest = read.to(n).plain;
    const marks = places.map((place) => shortOf(keyed(`begins ${place} ${n} ${digest}`)));
    const aliases = [words[index], original(keyed, space, keyed(digest))];
    // A final length between two steps has a digest of its own too.
    if (index === words.length - 1 && n < said.length)
      aliases.push(original(keyed, space, keyed(read.to(said.length).plain)));
    return marks.join('.') + ':' + aliases.join('.');
  });
}

/** It ended at this step, or before the next one. */
const ended = (keyed: Keyed, begins: string): string => shortOf(keyed(`ended ${begins}`));
/** It went on past the next one. */
const wentOn = (keyed: Keyed, begins: string): string => shortOf(keyed(`went on ${begins}`));

/** Under which short names one is remembered that is removed, beside its key. */
function namesOfGone(keyed: Keyed, begins: readonly string[]): string[] {
  return begins.flatMap((b, n) => {
    const name = n === begins.length - 1 ? ended : wentOn;
    const [marks = ''] = b.split(':');
    return marks.split('.').map((mark) => name(keyed, mark));
  });
}
/** Which of these names say that this one was removed: a shorter state of it, the same one, or a longer one. */
export function namesToAsk(r: Reader, begins: readonly string[]): string[] {
  const keyed = digests(r);
  return begins.flatMap((b, n) =>
    b
      .split(/[.:]/)
      .flatMap((mark) =>
        n === begins.length - 1 ? [ended(keyed, mark), wentOn(keyed, mark)] : [ended(keyed, mark)],
      ),
  );
}
/** What a purge can have written down of this conversation: the short form of its key, and how it begins. */
export const namesOf = (r: Reader, c: { key: string; begins?: readonly string[] }): string[] => [
  shortOf(c.key),
  ...namesToAsk(r, c.begins ?? []),
];
/** A report must also match a shorter version that was kept and later purged. */
export const talkOf = (r: Reader, c: { key: string; begins?: readonly string[] }): string =>
  namesOf(r, c).join('.');
export const isOneOf = (names: ReadonlySet<string>, talk: string): boolean =>
  talk.split('.').some((name) => names.has(name));

/** Only a contiguous opening is evidence. Already erased words cannot be reconstructed from a key or a date. */
function survivingNames(r: Reader, keyed: Keyed, key: string, digest: unknown): string[] {
  const rows = r
    .prepare(
      'SELECT space, position, speaker, text FROM imported_chats WHERE chat = ? AND position < ? ORDER BY position',
    )
    .all([key, STEPS.at(-1) ?? 0]);
  const said: OldMessage[] = [];
  for (const row of rows) {
    if (row['position'] !== said.length || row['text'] === '') break;
    said.push({ who: row['speaker'] as OldMessage['who'], text: String(row['text']), at: null });
  }
  const space = rows[0]?.['space'];
  if (typeof space !== 'string') return [];
  const names = namesOfGone(keyed, fromWords(keyed, space, said));
  if (typeof digest === 'string') names.push(ended(keyed, original(keyed, space, digest)));
  return names;
}

/** Older rows have a single mark per step, sometimes none. Read their evidence before the purge clears it. */
export function namesByKey(r: Reader, chats: readonly string[]): Map<string, string[]> {
  const row = r.prepare(
    "SELECT key, said_begins, said_digest FROM import_items WHERE key >= ?1 AND key < ?1 || 'g' LIMIT 1",
  );
  const keyed = digests(r);
  return new Map(
    [...new Set(chats)].filter(isShort).map((chat) => {
      const item = row.get([chat]);
      const saved = item?.['said_begins'];
      const marks = typeof saved === 'string' ? (JSON.parse(saved) as string[]) : [];
      const names = namesOfGone(keyed, marks);
      if (item !== undefined && !marks[0]?.includes(':'))
        names.push(...survivingNames(r, keyed, String(item['key']), item['said_digest']));
      return [chat, names];
    }),
  );
}
