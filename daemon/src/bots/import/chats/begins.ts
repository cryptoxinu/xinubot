import type { Reader } from '../../../engine/rows.ts';
import { digests } from '../../../memory/tombstones.ts';
import { type Gone, isShort, shortOf } from './gone.ts';
import { Reach } from './reach.ts';
import type { OldChat, OldMessage } from './recognise.ts';

/*
 * The file, the day in its name and the order of two conversations with the same id can all change. A purge also
 * remembers the opening messages. The same conversation can be longer or shorter in another export, so compare
 * the two at the last step that both have reached.
 */

const STEPS = [1, 2, 3, 4, 8, 16, 32, 64, 128, 256, 512, 1_024];
export const stepsIn = (count: number): number => STEPS.filter((n) => n <= count).length;

export function earlierOf(first: unknown): { count: number; digest: string } | undefined {
  if (typeof first !== 'string') return;
  const field = first.split(':')[3];
  if (!field) return;
  const [count, digest] = field.split('.');
  if (digest && Number.isSafeInteger(Number(count)) && Number(count) > 0)
    return { count: Number(count), digest };
}

type Keyed = (text: string) => string;
/** The digest from 0162 covers even a message that was later blanked or had a value taken out. */
const original = (keyed: Keyed, space: string, digest: string): string =>
  shortOf(keyed(`original ${space} ${digest}`));

/**
 * A legacy digest may end between checkpoints. Remember just those extra lengths under a separate keyed
 * name in the ledger, so replay knows where to compare without saving a mark for every message of every chat.
 */
const lengthsOf = (keyed: Keyed, space: string): string => shortOf(keyed(`original lengths ${space}`));
/** A waiting archive must already know the length when the original is purged after the count. */
export function retainedLengths(r: Reader, space: string): number[] {
  return r
    .prepare(
      `SELECT DISTINCT said_count, json_extract(said_begins, '$[0]') AS first FROM import_items i
       WHERE said_digest IS NOT NULL AND said_count IS NOT NULL
         AND (said_begins IS NULL OR instr(said_begins, ':') = 0
           OR json_extract(said_begins, '$[0]') LIKE '%:%:%:%')
         AND EXISTS (SELECT 1 FROM imported_chats c WHERE c.chat = i.key AND c.space = ?)`,
    )
    .all([space])
    .map((row) => earlierOf(row['first'])?.count ?? Number(row['said_count']))
    .filter((count) => !STEPS.includes(count));
}
export function legacyLengths(r: Reader, space: string, retained: readonly number[]): number[] {
  const removed = r
    .prepare('SELECT DISTINCT from_position FROM imported_chats_gone WHERE chat = ?')
    .all([lengthsOf(digests(r), space)])
    .map((row) => Number(row['from_position']));
  return [...new Set([...removed, ...retained])].sort((a, b) => a - b);
}

/** Between checkpoints a protected prefix has its own exact digest. Scope it to the
 * first mark, which includes the conversation id and space but survives a rename. */
const protectedName = (keyed: Keyed, first: string, digest: string): string =>
  shortOf(keyed(`prefix ${first} ${digest}`));

/** The rows kept before 0176 have the speakers and words but neither the id nor the original timestamp strings. */
function wordsOf(keyed: Keyed, space: string, said: readonly OldMessage[]): (count: number) => string {
  const words = new Reach(said.map(({ who, text }) => ({ who, text, at: null })));
  return (n) => shortOf(keyed(`words ${space} ${n} ${words.to(n).plain}`));
}

/**
 * One entry per step. Before the colon are the marks a purge writes, including the dated form for older lists.
 * The second field is for lookup only. On the first step a third field identifies the label used
 * by four-field counts. It is never a match on its own, even when an import stops at this step.
 */
export function beginsOf(
  r: Reader,
  space: string,
  { id, said }: OldChat,
  name: string,
  lengths: readonly number[],
  day?: string,
): string[] {
  const keyed = digests(r);
  const read = new Reach(said);
  const words = wordsOf(keyed, space, said);
  const steps = STEPS.slice(0, stepsIn(said.length));
  const days = day !== undefined && said[0]?.on === undefined ? [null, day] : [null];
  const places = days.map((d) => JSON.stringify([space, id ?? null, d]));
  let first = '';
  let at = 0;
  return steps.map((n, index) => {
    const digest = read.to(n).plain;
    const marks = places.map((place) => shortOf(keyed(`begins ${place} ${n} ${digest}`)));
    if (index === 0) first = marks[0]!;
    const aliases = [words(n), original(keyed, space, keyed(digest))];
    const between = (count: number): void => {
      const at = keyed(read.to(count).plain);
      aliases.push(original(keyed, space, at), protectedName(keyed, first, at));
    };
    const next = Math.min(STEPS[index + 1] ?? said.length, said.length);
    while (at < lengths.length && (lengths[at] ?? next) < next) {
      const count = lengths[at++];
      if (count !== undefined && count > n) between(count);
    }
    // A final length between two steps has a digest of its own too.
    if (index === steps.length - 1) {
      aliases.push(shorter(keyed, words(said.length)));
      if (n < said.length) between(said.length);
    }
    const label = index === 0 ? ':' + labelOf(keyed, space, name) : '';
    return marks.join('.') + ':' + aliases.join('.') + label;
  });
}

/** A surviving prefix shorter than the original is evidence only for a copy ending right there. */
const shorter = (keyed: Keyed, word: string): string => shortOf(keyed(`shorter ${word}`));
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
  return begins.flatMap((b, n) => {
    const marks = b.split(':', 2).flatMap((field) => field.split('.'));
    return marks.flatMap((mark) =>
      n === begins.length - 1 ? [ended(keyed, mark), wentOn(keyed, mark)] : [ended(keyed, mark)],
    );
  });
}
/** The first step is shared by every answer. A purge of older rows can also have recorded the
 * one-message ending from survivingNames, even if the conversation went on. */
export function openingNames(r: Reader, begins: readonly string[]): string[] {
  const names = namesToAsk(r, begins.slice(0, 1));
  const word = begins[0]?.split(':')[1]?.split('.')[0];
  if (word) {
    const keyed = digests(r);
    names.push(ended(keyed, shorter(keyed, word)));
  }
  return names;
}
/** Only an earlier count without openings asks for this exact match. A later export with its own
 * id and time must not inherit a purge just because another conversation had the same words. */
const labelOf = (keyed: Keyed, space: string, name: string): string =>
  shortOf(keyed(JSON.stringify(['counted label', space, name])));
const counted = (keyed: Keyed, label: string, digest: string): string =>
  shortOf(keyed(`counted ${label} ${digest}`));
type Named = { key: string; begins?: readonly string[]; digest?: string; name?: string };

/** Before 0176 the key could change with the path, but the digest covered the whole transcript. */
export function namesOf(r: Reader, c: Named, space?: unknown): string[] {
  const key = shortOf(c.key);
  if (c.begins !== undefined) return [key, ...namesToAsk(r, c.begins)];
  if (c.digest === undefined || typeof space !== 'string') return [key];
  const keyed = digests(r);
  const label = labelOf(keyed, space, c.name ?? '');
  return [key, ended(keyed, original(keyed, space, c.digest)), counted(keyed, label, c.digest)];
}
/** A report must also match a shorter version that was kept and later purged. */
export const talkOf = (r: Reader, c: Named, space?: unknown): string => namesOf(r, c, space).join('.');
export const isOneOf = (names: ReadonlySet<string>, talk: string): boolean =>
  talk.split('.').some((name) => names.has(name));

/** Only a contiguous opening is evidence. Already erased words cannot be reconstructed from a key or a date. */
function survivingNames(
  r: Reader,
  keyed: Keyed,
  key: string,
  digest: unknown,
  count: unknown,
  lengths?: Gone[],
): string[] {
  const rows = r
    .prepare('SELECT space, position, speaker, text FROM imported_chats WHERE chat = ? ORDER BY position')
    .all([key]);
  const said: OldMessage[] = [];
  for (const row of rows) {
    if (row['position'] !== said.length || row['text'] === '') break;
    said.push({ who: row['speaker'] as OldMessage['who'], text: String(row['text']), at: null });
  }
  const space = rows[0]?.['space'];
  if (typeof space !== 'string') return [];
  const words = wordsOf(keyed, space, said);
  const names: string[] = [];
  if (typeof digest === 'string' && typeof count === 'number') {
    // Only legacy rows need these exact endings. A shared checkpoint alone could also match a sibling.
    for (let n = 1; n <= said.length; n++) {
      const word = words(n);
      names.push(ended(keyed, n === count ? word : shorter(keyed, word)));
    }
  } else names.push(...namesOfGone(keyed, STEPS.slice(0, stepsIn(said.length)).map(words)));
  if (typeof digest === 'string') {
    names.push(ended(keyed, original(keyed, space, digest)));
    if (typeof count === 'number' && !STEPS.includes(count))
      lengths?.push({ chat: lengthsOf(keyed, space), from: count, to: count });
  }
  return names;
}

/** Older rows have a single mark per step, sometimes none. Read their evidence before the purge clears it. */
export function namesByKey(r: Reader, chats: readonly string[], lengths?: Gone[]): Map<string, string[]> {
  const row = r.prepare(
    `SELECT key, said_begins, said_digest, said_count,
       (SELECT space FROM imported_chats WHERE chat = import_items.key LIMIT 1) AS space
     FROM import_items WHERE key >= ?1 AND key < ?1 || 'g' LIMIT 1`,
  );
  const keyed = digests(r);
  return new Map(
    [...new Set(chats)].filter(isShort).map((chat) => {
      const item = row.get([chat]);
      const saved = item?.['said_begins'];
      const marks = typeof saved === 'string' ? (JSON.parse(saved) as string[]) : [];
      const names = namesOfGone(keyed, marks);
      if (item !== undefined && !marks[0]?.includes(':'))
        names.push(
          ...survivingNames(r, keyed, String(item['key']), item['said_digest'], item['said_count'], lengths),
        );
      else if (typeof item?.['said_digest'] === 'string') {
        // A later whole purge clears said_begins. Carry the earlier end into the
        // same ledger entry before that happens, even if the chat has since grown.
        const prior = earlierOf(marks[0]);
        if (prior && prior.count < Number(item['said_count'])) {
          const index = STEPS.indexOf(prior.count);
          if (index >= 0) names.push(...namesOfGone(keyed, marks.slice(index, index + 1)));
          else if (typeof item['space'] === 'string') {
            const first = marks[0]!.split(':')[0]!.split('.')[0]!;
            names.push(ended(keyed, protectedName(keyed, first, prior.digest)));
            lengths?.push({ chat: lengthsOf(keyed, item['space']), from: prior.count, to: prior.count });
          }
        }
        const label = marks[0]?.split(':')[2];
        if (label !== undefined) names.push(counted(keyed, label, item['said_digest']));
      }
      return [chat, names];
    }),
  );
}
