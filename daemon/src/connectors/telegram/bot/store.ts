import type { JsonObject, Labels } from '@xinu/proto';
import { setMeta } from '../../../bots/home-log.ts';
import { type Reader, meta } from '../../../engine/rows.ts';
import type { ServiceDeleteEntry } from '../../../ports.ts';
import { digests } from '../../../memory/tombstones.ts';
import type { Row, Tx } from '../../../store/index.ts';
import { sourceRef } from '../../shared/handles.ts';
import type { MaskSecrets } from '../../shared/mask.ts';
import type { Attached, BotMessage } from './methods.ts';

// `telegram_messages` and its mirror for the search. The Bot API has no history, so this is all that is known of a chat. The
// mirror has no trigger of its own: whoever changes a row here changes both.

const SEQ = 'telegram.seq';
/** What all of it takes on the disk at the most, counted along with every change here. */
const SIZE = 'telegram.size';
/** Of all accounts together (rule 25). */
export const MOST_KEPT = 200 * 1000 ** 2;
/** So much is left when some had to go, so that not every message after that makes room anew. */
const LEFT = 0.95;
/**
 * What one message takes at the most: its row, the copy of its words in the mirror, the index of them there, and the two
 * indexes of the table. `tg.store_size` holds it against the pages of a real file.
 */
const BYTES = `(600 + octet_length(labels) + 3 * (octet_length(text) + octet_length(sender) + octet_length(chat_title))
  + ifnull(octet_length(attachment), 0))`;
/** What may be read: nothing that was set aside, and nothing whose words have gone. */
const VISIBLE = "withheld = 0 AND chat_title <> ''";

export interface StoredMessage {
  seq: number;
  account: string;
  chat: string;
  id: string;
  at: number;
  sender: string;
  chatTitle: string;
  text: string;
  isOwn: boolean;
  edited: boolean;
  replyTo: string | null;
  attachment: Attached | null;
}
const messageOf = (r: Row): StoredMessage => ({
  ...{ seq: Number(r['seq']), account: String(r['account_id']), chat: String(r['chat_id']) },
  ...{ id: String(r['message_id']), at: Number(r['at']), sender: String(r['sender']) },
  ...{ chatTitle: String(r['chat_title']), text: String(r['text']), isOwn: r['own'] === 1 },
  ...{ edited: r['edited_at'] !== null, replyTo: r['reply_to'] === null ? null : String(r['reply_to']) },
  attachment: r['attachment'] === null ? null : (JSON.parse(String(r['attachment'])) as Attached),
});

/** The number of the newest message that was ever kept, also when that one is gone. No number is given twice. */
export function newestSeq(r: Reader): number {
  const top = r.prepare('SELECT ifnull(max(seq), 0) AS seq FROM telegram_messages').get([]);
  return Math.max(Number(meta(r, SEQ) ?? 0), Number(top?.['seq'] ?? 0));
}

const put = (t: Tx, seq: number): void =>
  void t
    .prepare(
      `INSERT INTO telegram_messages_fts (rowid, sender, chat_title, text)
       SELECT seq, sender, chat_title, text FROM telegram_messages WHERE seq = ?`,
    )
    .run([seq]);
const take = (t: Tx, seq: number): void =>
  void t.prepare('DELETE FROM telegram_messages_fts WHERE rowid = ?').run([seq]);

export const labelsOf = (space: string, account: string, chat: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true },
  privateSources: [sourceRef(account, chat)],
});
/** Null while nobody has counted. */
const sizeOf = (r: Reader): number | null => {
  const known = meta(r, SIZE);
  return known === null ? null : Number(known);
};
const bytesOf = (r: Reader, seqs: readonly number[]): number =>
  Number(
    r
      .prepare(
        `SELECT ifnull(sum(${BYTES}), 0) AS n FROM telegram_messages WHERE seq IN (SELECT value FROM json_each(?))`,
      )
      .get([JSON.stringify(seqs)])?.['n'] ?? 0,
  );
const resize = (t: Tx, by: number): void =>
  void t
    .prepare('UPDATE meta SET value = CAST(max(0, CAST(value AS INTEGER) + ?) AS TEXT) WHERE key = ?')
    .run([by, SIZE]);
/** Where a message was written: never more than the limit is kept, not even until the night (rule 25). */
function holdLimit(t: Tx, now: number, most: number): void {
  const size = sizeOf(t);
  if (size === null || size > most) shrink(t, now, most);
}

const attachmentText = (a: Attached | undefined, mask: MaskSecrets): string | null =>
  a === undefined
    ? null
    : JSON.stringify({ ...a, ...(a.name === undefined ? {} : { name: mask(a.name).text }) });

/**
 * Keeps one new message, with codes and sign-in links taken out. False for one that is there already. Whatever the chat sent
 * before that was set aside can be read again, as this shows that the owner still lets the bot see the chat (rule 21).
 */
export function keepMessage(
  t: Tx,
  a: { id: string; space: string },
  m: BotMessage,
  o: { isOwn: boolean; mask: MaskSecrets; now: number; most?: number },
): boolean {
  const known = t.prepare(
    'SELECT 1 AS n FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND message_id = ?',
  );
  if (known.get([a.id, m.chat.id, m.id]) !== undefined) return false;
  const seq = newestSeq(t) + 1;
  t.prepare(
    `INSERT INTO telegram_messages (seq, account_id, chat_id, message_id, at, sender, chat_title, text, attachment,
       labels, withheld, created_at, own, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run([
    ...[seq, a.id, m.chat.id, m.id, m.at, o.isOwn ? '' : o.mask(m.from.name).text],
    // A chat without a name is known by its number, as an empty name says that the words have gone.
    ...[o.mask(m.chat.title).text || m.chat.id, o.mask(m.text).text, attachmentText(m.attachment, o.mask)],
    ...[JSON.stringify(labelsOf(a.space, a.id, m.chat.id)), o.now, o.isOwn ? 1 : 0, m.replyTo ?? null],
  ]);
  setMeta(t, SEQ, String(seq), o.now);
  put(t, seq);
  t.prepare(
    'UPDATE telegram_messages SET withheld = 0 WHERE account_id = ? AND chat_id = ? AND withheld = 1',
  ).run([a.id, m.chat.id]);
  resize(t, bytesOf(t, [seq]));
  holdLimit(t, o.now, o.most ?? MOST_KEPT);
  return true;
}
/**
 * The new words take the place of the old ones. One that was never kept stays unknown: it is from before. One whose words
 * went, by a purge or by its age, gets none again.
 */
export function editMessage(
  t: Tx,
  account: string,
  m: BotMessage,
  o: { mask: MaskSecrets; now: number; most?: number },
): void {
  const row = t
    .prepare(
      `SELECT seq FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND message_id = ? AND chat_title <> ''`,
    )
    .get([account, m.chat.id, m.id]);
  if (row === undefined) return;
  const seq = Number(row['seq']);
  const before = bytesOf(t, [seq]);
  take(t, seq);
  t.prepare('UPDATE telegram_messages SET text = ?, attachment = ?, edited_at = ? WHERE seq = ?').run([
    ...[o.mask(m.text).text, attachmentText(m.attachment, o.mask), m.editedAt ?? o.now, seq],
  ]);
  put(t, seq);
  resize(t, bytesOf(t, [seq]) - before);
  holdLimit(t, o.now, o.most ?? MOST_KEPT);
}

function drop(t: Tx, seqs: readonly number[]): void {
  if (seqs.length === 0) return;
  resize(t, -bytesOf(t, seqs));
  for (const seq of seqs) {
    take(t, seq);
    t.prepare('DELETE FROM telegram_messages WHERE seq = ?').run([seq]);
  }
}
const seqsOf = (r: Reader, where: string, params: (string | number)[]): number[] =>
  r
    .prepare(`SELECT seq FROM telegram_messages WHERE ${where}`)
    .all(params)
    .map((x) => Number(x['seq']));

/** Which of these are kept here, by their ids at the service. */
export const keptOf = (r: Reader, account: string, chat: string, ids: readonly string[]): string[] =>
  r
    .prepare(
      `SELECT message_id FROM telegram_messages WHERE account_id = ? AND chat_id = ?
         AND message_id IN (SELECT value FROM json_each(?))`,
    )
    .all([account, chat, JSON.stringify(ids)])
    .map((x) => String(x['message_id']));
export const dropMessages = (t: Tx, account: string, chat: string, ids: readonly string[]): void =>
  drop(
    t,
    seqsOf(t, 'account_id = ? AND chat_id = ? AND message_id IN (SELECT value FROM json_each(?))', [
      ...[account, chat, JSON.stringify(ids)],
    ]),
  );
export const dropAccount = (t: Tx, account: string): void => drop(t, seqsOf(t, 'account_id = ?', [account]));

/** Those of these rows that are of this account. */
export const dropOf = (t: Tx, account: string, seqs: readonly number[]): void =>
  drop(
    t,
    seqsOf(t, 'account_id = ? AND seq IN (SELECT value FROM json_each(?))', [account, JSON.stringify(seqs)]),
  );

/** How the ledger names messages: nobody can tell from it which chat they were of. */
export function digestsOf(r: Reader, account: string, chat: string, ids: readonly string[]): string[] {
  const digest = digests(r);
  return ids.map((id) => digest(`telegram ${account} ${chat} ${id}`));
}
/** For a store that is older than the line: what it names goes again. */
export function dropDeleted(t: Tx, e: Pick<ServiceDeleteEntry, 'account' | 'digests'>): void {
  const [digest, gone] = [digests(t), new Set(e.digests)];
  const rows = t
    .prepare('SELECT seq, chat_id, message_id FROM telegram_messages WHERE account_id = ?')
    .all([e.account]);
  drop(
    t,
    rows
      .filter((x) =>
        gone.has(digest(`telegram ${e.account} ${String(x['chat_id'])} ${String(x['message_id'])}`)),
      )
      .map((x) => Number(x['seq'])),
  );
}

export const withholdAll = (t: Tx, account: string): void =>
  void t.prepare('UPDATE telegram_messages SET withheld = 1 WHERE account_id = ?').run([account]);
export const giveBackAll = (t: Tx, account: string): void =>
  void t.prepare('UPDATE telegram_messages SET withheld = 0 WHERE account_id = ?').run([account]);
export const hasWithheld = (r: Reader, account: string, chat: string): boolean =>
  r
    .prepare(
      'SELECT 1 AS n FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND withheld = 1 LIMIT 1',
    )
    .get([account, chat]) !== undefined;

// -- What may be read

/** The words of a question as the index takes them. Null when there is no word in it. */
function matchOf(query: string): string | null {
  const words = query.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return words.length === 0 ? null : words.map((w) => `"${w}"`).join(' ');
}

export const chatsIn = (r: Reader, account: string): { id: string; title: string; lastAt: number }[] =>
  r
    .prepare(
      `SELECT chat_id, chat_title, max(at) AS last FROM telegram_messages WHERE account_id = ? AND ${VISIBLE}
       GROUP BY chat_id ORDER BY last DESC, chat_id`,
    )
    .all([account])
    .map((x) => ({ id: String(x['chat_id']), title: String(x['chat_title']), lastAt: Number(x['last']) }));
export function chatIn(r: Reader, account: string, chat: string): { title: string; since: number } | null {
  const row = r
    .prepare(
      `SELECT chat_title, (SELECT min(at) FROM telegram_messages WHERE account_id = ?1 AND chat_id = ?2) AS since
       FROM telegram_messages WHERE account_id = ?1 AND chat_id = ?2 AND ${VISIBLE}
       ORDER BY at DESC, seq DESC LIMIT 1`,
    )
    .get([account, chat]);
  return row === undefined ? null : { title: String(row['chat_title']), since: Number(row['since']) };
}
/** The newest first. */
export function messagesIn(
  r: Reader,
  account: string,
  chat: string,
  { before, limit }: { before: string | null; limit: number },
): StoredMessage[] {
  const place =
    before === null
      ? null
      : r
          .prepare(
            'SELECT at, seq FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND message_id = ?',
          )
          .get([account, chat, before]);
  if (place === undefined) return [];
  return r
    .prepare(
      `SELECT * FROM telegram_messages WHERE account_id = ?1 AND chat_id = ?2 AND ${VISIBLE}
         AND (?3 IS NULL OR (at, seq) < (?3, ?4)) ORDER BY at DESC, seq DESC LIMIT ?5`,
    )
    .all([account, chat, place === null ? null : Number(place['at']), Number(place?.['seq'] ?? 0), limit])
    .map(messageOf);
}
export function messageIn(r: Reader, account: string, chat: string, id: string): StoredMessage | null {
  const row = r
    .prepare(
      `SELECT * FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND message_id = ? AND ${VISIBLE}`,
    )
    .get([account, chat, id]);
  return row === undefined ? null : messageOf(row);
}
/** The same where it matters why there is none. `gone_words`: it is known, and nothing of what it said is kept. */
export function messageOrWhy(
  r: Reader,
  account: string,
  chat: string,
  id: string,
): StoredMessage | 'gone_words' | null {
  const row = r
    .prepare(
      `SELECT * FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND message_id = ? AND withheld = 0`,
    )
    .get([account, chat, id]);
  if (row === undefined) return null;
  return row['chat_title'] === '' ? 'gone_words' : messageOf(row);
}
export function searchIn(
  r: Reader,
  account: string,
  query: string,
  o: { chats: readonly string[]; since: number; limit: number },
): StoredMessage[] {
  const match = matchOf(query);
  if (match === null) return [];
  return r
    .prepare(
      `SELECT m.* FROM telegram_messages_fts f JOIN telegram_messages m ON m.seq = f.rowid
       WHERE telegram_messages_fts MATCH ? AND m.account_id = ? AND m.withheld = 0 AND m.chat_title <> '' AND m.at >= ?
         AND m.chat_id IN (SELECT value FROM json_each(?)) ORDER BY m.at DESC, m.seq DESC LIMIT ?`,
    )
    .all([match, account, o.since, JSON.stringify(o.chats), o.limit])
    .map(messageOf);
}
/** In the order in which they came. */
export const messagesSince = (r: Reader, account: string, seq: number, limit: number): StoredMessage[] =>
  r
    .prepare(
      `SELECT * FROM telegram_messages WHERE account_id = ? AND ${VISIBLE} AND seq > ? ORDER BY seq LIMIT ?`,
    )
    .all([account, seq, limit])
    .map(messageOf);
/** When the other person last wrote there, also when the words of it have gone since. */
export function lastFromThem(r: Reader, account: string, chat: string): number | null {
  const row = r
    .prepare(
      `SELECT max(at) AS at FROM telegram_messages WHERE account_id = ? AND chat_id = ? AND own = 0 AND withheld = 0`,
    )
    .get([account, chat]);
  return row === undefined || row['at'] === null ? null : Number(row['at']);
}

// -- What goes by itself (rules 19 and 25)

/** The words, the names and the search for them go. What stays says that the message is known, and when it came. */
function blank(t: Tx, seqs: readonly number[]): void {
  if (seqs.length === 0) return;
  const before = bytesOf(t, seqs);
  const clear = t.prepare(
    "UPDATE telegram_messages SET text = '', sender = '', chat_title = '', attachment = NULL WHERE seq = ?",
  );
  for (const seq of seqs) {
    take(t, seq);
    clear.run([seq]);
  }
  resize(t, bytesOf(t, seqs) - before);
}
const HAS_WORDS = "(text <> '' OR sender <> '' OR chat_title <> '' OR attachment IS NOT NULL)";
/** What was kept so long ago goes. */
export const dropOlder = (t: Tx, account: string, than: number): void =>
  drop(t, seqsOf(t, 'account_id = ? AND at < ?', [account, than]));
/** The same for the words alone, by when they came here. */
export const blankOlder = (t: Tx, account: string, than: number): void =>
  blank(t, seqsOf(t, `account_id = ? AND created_at < ? AND ${HAS_WORDS}`, [account, than]));
/** The words of these messages of one account, given as `<chat>:<id>`. */
export const blankThese = (t: Tx, account: string, names: readonly string[]): void =>
  blank(
    t,
    seqsOf(
      t,
      `account_id = ? AND ${HAS_WORDS} AND chat_id || ':' || message_id IN (SELECT value FROM json_each(?))`,
      [account, JSON.stringify(names)],
    ),
  );
/** Counts all of it, and the oldest go when it is more than `most`. */
export function shrink(t: Tx, now: number, most = MOST_KEPT): void {
  const count = (): number =>
    Number(t.prepare(`SELECT ifnull(sum(${BYTES}), 0) AS n FROM telegram_messages`).get([])?.['n'] ?? 0);
  if (count() > most) {
    const over = t
      .prepare(
        `SELECT seq FROM (SELECT seq, sum(${BYTES}) OVER (ORDER BY seq DESC) AS upto FROM telegram_messages)
         WHERE upto > ?`,
      )
      .all([Math.floor(most * LEFT)]);
    drop(
      t,
      over.map((x) => Number(x['seq'])),
    );
  }
  setMeta(t, SIZE, String(count()), now);
}

// -- One chat as a thing that the owner takes away

/** How the refs of chats begin. */
export const CHAT = 'tgc:';
/** What a chat is called where the owner forgets it. The number of a person does not stand in it. */
export const chatRef = (r: Reader, account: string, chat: string): string =>
  `${CHAT}${digests(r)(`telegram chat ${account} ${chat}`)}`;
export interface KeptChat {
  ref: string;
  account: string;
  chat: string;
  title: string;
  lastAt: number;
  seqs: number[];
}
/** The chats behind these refs, with all that is kept of them, also what was set aside. */
export function chatsBehind(r: Reader, refs: readonly string[]): KeptChat[] {
  const wanted = new Set(refs.filter((ref) => ref.startsWith(CHAT)));
  return wanted.size === 0 ? [] : chatsKept(r).filter((c) => wanted.has(c.ref));
}
/** For the owner alone: every chat of which something is kept, the newest first. */
export function chatsKept(r: Reader): KeptChat[] {
  return r
    .prepare(
      `SELECT account_id, chat_id, max(chat_title) AS title, max(at) AS last, json_group_array(seq) AS seqs
       FROM telegram_messages GROUP BY account_id, chat_id ORDER BY last DESC, chat_id`,
    )
    .all([])
    .map((x) => ({
      ...{ ref: chatRef(r, String(x['account_id']), String(x['chat_id'])), account: String(x['account_id']) },
      ...{ chat: String(x['chat_id']), title: String(x['title']), lastAt: Number(x['last']) },
      seqs: JSON.parse(String(x['seqs'])) as number[],
    }));
}
export const textsOf = (r: Reader, seqs: readonly number[]): { seq: number; at: number; text: string }[] =>
  r
    .prepare('SELECT seq, at, text FROM telegram_messages WHERE seq IN (SELECT value FROM json_each(?))')
    .all([JSON.stringify(seqs)])
    .map((x) => ({ seq: Number(x['seq']), at: Number(x['at']), text: String(x['text']) }));
/** The rows go whole, and with them the name of the chat. */
export const forgetChats = (t: Tx, refs: readonly string[]): void =>
  drop(
    t,
    chatsBehind(t, refs).flatMap((c) => c.seqs),
  );

export const attachmentOf = (a: Attached): JsonObject => ({
  kind: a.kind,
  ...(a.name === undefined ? {} : { name: a.name }),
  ...(a.bytes === undefined ? {} : { bytes: a.bytes }),
});
