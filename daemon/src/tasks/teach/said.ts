import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { namedIn, unheardOf } from '../../engine/unheard.ts';
import { XinuError } from '../../errors.ts';
import { THEIR_MESSAGE, openTo, workOf } from '../../memory/pass/own-messages.ts';
import { ownWords, sentencesOf } from '../../memory/pass/own-words.ts';
import { heldIn } from '../../vault/items.ts';
import { isSecretField } from '../../vault/kinds.ts';
import { recognise } from '../../vault/recognise.ts';
import { announcesText } from '../route/dictated.ts';
import { isSmallTalk } from '../route/sure.ts';
import { DOUBTFUL } from './voice.ts';

/** An item of the vault that stands in the owner's words in the place of its value. */
export interface KeptItem {
  start: number;
  end: number;
  item: string;
  title: string;
  /** Several words without quotes: nobody can be sure that all of them are the password. */
  isDoubtful?: true;
}
/** One message of the owner: only what they typed or spoke, and no value of a secret. */
export interface Said {
  messageId: string;
  /** Every place in it is the same place in the texts of the message, joined by line ends. */
  words: string;
  items: KeptItem[];
  /** The vault has yet to say whether a part of the instruction was a secret at all. */
  hasUnread?: true;
  /** Secrets that no vault has taken: they are dots here, and nothing refers to them. */
  masked: { start: number; end: number }[];
  /** With them came something that was pasted, quoted or attached, which they can speak of. */
  hasMore?: true;
  /** The message before it announced a text for somebody else: this one is that text, or may be. */
  announced?: 'sure' | 'maybe';
}
const MASK = '•';
type TextBlock = Extract<MessageBlock, { type: 'text' }>;
/** With the ranges that the vault puts into a message (R-311). */
interface Ranged {
  start: number;
  end: number;
  kind: string;
  item?: string;
}
const rangesOf = (b: TextBlock): Ranged[] => b.ranges ?? [];
const STAND_IN = /^\[vault: ([^\][\n]{0,400})\]$/;

/** What a message of the owner teaches with. A stand-in of the vault is their word; what was pasted is not. */
export function saidIn(messageId: string, blocks: readonly MessageBlock[]): Said {
  const theirs = blocks.map((b): MessageBlock => {
    if (b.type !== 'text' || b.ranges === undefined) return b;
    const strange = rangesOf(b).filter((r) => r.kind !== 'vault' && r.kind !== 'kept_plain');
    return { ...b, ranges: strange as NonNullable<TextBlock['ranges']> };
  });
  const words = ownWords(theirs);
  const items: KeptItem[] = [];
  const all = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  const hasMore =
    blocks.some((b) => b.type !== 'text') || [...all.matchAll(/\S/g)].some((m) => words[m.index] === ' ');
  let from = 0;
  for (const b of blocks) {
    if (b.type !== 'text') continue;
    for (const r of rangesOf(b)) {
      const title = STAND_IN.exec(b.text.slice(r.start, r.end))?.[1];
      const [start, end] = [from + r.start, from + r.end];
      if (
        r.kind === 'vault' &&
        r.item !== undefined &&
        title !== undefined &&
        words.slice(start, end).trim() !== ''
      )
        items.push({
          ...{ start, end, item: r.item, title: title.replace(DOUBTFUL, '').trim() },
          ...(title.endsWith(DOUBTFUL) ? { isDoubtful: true } : {}),
        });
    }
    from += b.text.length + 1;
  }
  const left = recognise(words).filter((f) => isSecretField(f.kind, f.field));
  const plain = left.reduce(
    (w, { start, end }) => w.slice(0, start) + w.slice(start, end).replace(/\S/g, MASK) + w.slice(end),
    words,
  );
  const masked = left.map(({ start, end }) => ({ start, end }));
  return { messageId, words: plain, items, masked, ...(hasMore ? { hasMore } : {}) };
}

const NOT_THEIRS = (): never => {
  throw new XinuError('policy_blocked', 'only what the owner said in this chat can teach', {
    reason: 'not_the_owner',
  });
};
/**
 * Whether the owner has not said yet that the device of this message is theirs, or has said that it is not. Until then its
 * words teach nothing and take nothing back (R-541). With "It was me" they are read like any other.
 */
export const isInQuestion = (r: Reader, messageId: string): boolean =>
  r
    .prepare(
      'SELECT 1 AS n FROM messages m JOIN devices d ON d.id = m.device_id WHERE m.id = ? AND d.is_owners = 0',
    )
    .get([messageId]) !== undefined;
/** Whether the owner said only after this message that its device is theirs. */
export const waitedForOwner = (r: Reader, messageId: string): boolean =>
  r
    .prepare(
      'SELECT 1 AS n FROM messages m JOIN devices d ON d.id = m.device_id WHERE m.id = ? AND d.vouched_at > m.created_at',
    )
    .get([messageId]) !== undefined;
/** Who reads what the owner said: a run at work, or code after it. */
export interface ReadIn {
  threadId: string;
  runId?: string;
  /** What that run answers now, when whoever asks has looked for whom it is. No run is marked on it yet. */
  own?: readonly string[];
}
/**
 * The owner's own messages of this thread (R-372): from a paired phone or Mac, answered by a run that the owner started.
 * Any other id is refused, and nothing says which (SEC-362). So is what was said for one model alone that has not answered
 * it, for every other run and while it waits (R-736).
 */
export function saidBy(
  r: Reader,
  { threadId, runId, own = [] }: ReadIn,
  messageIds: readonly string[],
): Said[] {
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return NOT_THEIRS();
  const rows = r
    .prepare(
      `SELECT m.id, m.n, m.created_at, m.blocks FROM messages m
         JOIN devices d ON d.id = m.device_id LEFT JOIN runs x ON x.id = m.run_id
       WHERE m.thread_id = ? AND ${THEIR_MESSAGE}
         AND m.id IN (SELECT value FROM json_each(?))
         AND (m.run_id IS NULL OR x.source = 'owner' AND x.parent_id IS NULL AND x.automation IS NULL)
       ORDER BY m.n`,
    )
    .all([threadId, JSON.stringify(ids)]);
  if (rows.length < ids.length) return NOT_THEIRS();
  const open = openTo(r, runId === undefined ? [] : workOf(r, runId), ids);
  if (ids.some((id) => !open.has(id) && !own.includes(id))) return NOT_THEIRS();
  return rows.map((m) => {
    const said = saidIn(String(m['id']), JSON.parse(String(m['blocks'])) as MessageBlock[]);
    const held = said.items.length === 0 ? [] : heldIn(r, { messageId: said.messageId });
    const unread = said.items.some((i) => held.includes(i.item));
    const announced = announcedBefore(r, threadId, { n: Number(m['n']), at: Number(m['created_at']) });
    return {
      ...said,
      ...(unread ? { hasUnread: true as const } : {}),
      ...(announced === null ? {} : { announced }),
    };
  });
}
/**
 * The messages of the owner whose sentences may stand in what a run is asked with: those that it has read, and those that
 * wait for it, as no run is marked on them before the first answer. What is for one model alone is answered alone (R-736):
 * while it is, nothing else that waits stands beside it, and for any other run it is not there, with all behind it.
 * `isNamed`: whether a message says itself who is to answer it.
 */
export function askedWith(
  r: Reader,
  { runId, threadId }: { runId: string; threadId: string },
  isNamed: (messageId: string) => boolean,
): string[] {
  const rows = r
    .prepare(
      `SELECT id, run_id FROM messages WHERE role = 'owner'
         AND (run_id = ?1 OR (run_id IS NULL AND thread_id = ?2)) ORDER BY n`,
    )
    .all([runId, threadId]);
  const idsOf = (isRead: boolean): string[] =>
    rows.filter((m) => (m['run_id'] !== null) === isRead).map((m) => String(m['id']));
  const [read, waiting] = [idsOf(true), idsOf(false)];
  const [named, unheard, last] = [namedIn(r, runId), unheardOf(r, read), read.at(-1)];
  const mine = waiting.filter((id) => named.includes(id));
  if (mine.length > 0) return mine;
  if (last !== undefined && unheard.has(last)) return [last];
  // An order that is taken up again is marked with the run that had it first.
  if (last === undefined && named.length > 0) return [];
  const next = waiting.findIndex(isNamed);
  return [...read.filter((id) => !unheard.has(id)), ...(next < 0 ? waiting : waiting.slice(0, next))];
}
/** What the vault can hold of "Translate my next message into French.": all of it, or words that it held before. */
const HELD_OF_IT = ['translate my next message', 'my next message', 'translate my', 'translate', 'message'];
/** So many held places are filled in. An announcement is short and has no more. */
const MOST_FILLED = 3;
/** Whether the words around what the vault holds back can be those of an announcement. */
function mayAnnounce(words: string, held: readonly KeptItem[]): boolean {
  const [last, ...rest] = held;
  if (last === undefined) return announcesText(words) === 'sure';
  return HELD_OF_IT.some((x) => mayAnnounce(words.slice(0, last.start) + x + words.slice(last.end), rest));
}
/**
 * The held items that can be of an announcement. One that is a whole sentence can be where nothing else is said. Beside
 * other sentences no word speaks for it: "Find hotels in Porto. [the names to leave out]" is work.
 */
function mayBeOfOne({ words, items }: Said, held: readonly string[]): KeptItem[] {
  const open = items.filter((i) => held.includes(i.item));
  const left = open.reduce(
    (w, { start, end }) => w.slice(0, start) + ' '.repeat(end - start) + w.slice(end),
    words,
  );
  const speaking = sentencesOf(words).filter(
    (s) => /\p{L}/u.test(left.slice(s.start, s.end)) && !isSmallTalk(s.text),
  );
  return speaking.length === 0
    ? open
    : open.filter((i) => speaking.some((s) => s.start < i.end && i.start < s.end));
}
/**
 * Whether a message announces that the next one is a text for somebody else. What the vault holds back of it is not known
 * yet, so where it may have said just that, it did. `held`: the items that nobody has read.
 */
export function announcedIn(said: Said, held: readonly string[]): 'sure' | 'maybe' | null {
  if (said.hasMore === true) return null;
  const open = mayBeOfOne(said, held).sort((a, b) => b.start - a.start);
  if (open.length > 0 && mayAnnounce(said.words, open.slice(-MOST_FILLED))) return 'sure';
  return announcesText(said.words);
}
/** So long after it, a message is no longer the text that the one before it spoke of. */
const NEXT_MS = 60 * 60_000;
/** "Translate my next message into French.": then this one is that text. Nothing of it is taken away for that. */
function announcedBefore(r: Reader, threadId: string, m: { n: number; at: number }): 'sure' | 'maybe' | null {
  const before = r
    .prepare(
      `SELECT id, blocks FROM messages m WHERE thread_id = ? AND n < ? AND role = 'owner' AND created_at > ?
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = m.device_id AND d.is_owners = 0)
       ORDER BY n DESC LIMIT 1`,
    )
    .get([threadId, m.n, m.at - NEXT_MS]);
  if (before === undefined) return null;
  const said = saidIn(String(before['id']), JSON.parse(String(before['blocks'])) as MessageBlock[]);
  return announcedIn(said, said.items.length === 0 ? [] : heldIn(r, { messageId: said.messageId }));
}
