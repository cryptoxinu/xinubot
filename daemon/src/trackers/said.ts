import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { FORWARDED, ownWords } from '../memory/pass/own-words.ts';
import { ownWordsIn, picturesIn } from '../runtime/input.ts';

/**
 * The device on which the owner typed or spoke this message in this space (rule 38). Null for a message that another hand
 * has a part in: something pasted, quoted, forwarded or attached, and for one from a program or a device in question.
 */
export function saidOn(r: Reader, messageId: string, space: string): string | null {
  const row = sentIn(r, messageId, space);
  if (row === null) return null;
  const { blocks, kind, deviceId } = row;
  return isTheirWord(blocks, ownWordsIn({ blocks: JSON.stringify(blocks), kind })) ? deviceId : null;
}
/** The same for a message with a picture of theirs: whatever else is in it is their own word, or there is nothing else. */
export function givenOn(r: Reader, messageId: string, space: string): string | null {
  const row = sentIn(r, messageId, space);
  if (row === null) return null;
  const given = picturesIn({ blocks: JSON.stringify(row.blocks), kind: row.kind });
  return given !== null && (given.words === '' || isTheirWord(row.blocks, given.words)) ? row.deviceId : null;
}

interface Sent {
  blocks: MessageBlock[];
  kind: unknown;
  deviceId: string;
}
function sentIn(r: Reader, messageId: string, space: string): Sent | null {
  const row = r
    .prepare(
      `SELECT m.blocks, m.device_id, d.kind FROM messages m JOIN threads t ON t.id = m.thread_id
         JOIN devices d ON d.id = m.device_id
       WHERE m.id = ? AND m.role = 'owner' AND t.space = ? AND d.is_owners = 1`,
    )
    .get([messageId, space]);
  if (row === undefined) return null;
  const blocks = JSON.parse(String(row['blocks'])) as MessageBlock[];
  return { blocks, kind: row['kind'], deviceId: String(row['device_id']) };
}
/** All of it stands in marks of a quotation, whatever its length: then somebody else has said it. */
const QUOTATION = /^\s*["“”„‟«»‹›'‘’‚‛][^"“”„‟«»‹›]*["“”‟«»‹›'‘’][\s.!?…]*$/u;

function isTheirWord(blocks: readonly MessageBlock[], words: string | null): boolean {
  if (words === null || FORWARDED.test(words) || QUOTATION.test(words)) return false;
  // Behind a mark of a quotation or inside a fence stand the words of somebody else, typed or not.
  const own = ownWords(blocks);
  const letters = (text: string): string => text.replace(/\s+/g, '');
  return letters(own) === letters(words);
}

/** Words of the owner by which a bot does what they said, with the message in which they stand. */
export interface Order {
  id: string;
  words: string;
  deviceId: string;
}
/** So many of the newest messages of a talk are looked at. */
const MOST_LOOKED = 200;
const flat = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟«»]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/^["' ]+|["'.!?… ]+$/g, '');
const bare = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Fewer words than this stand in nearly every talk, so they count only when they are the whole of a message. */
const FEWEST = 3;
function holds(text: string, part: string): boolean {
  const [all, some] = [bare(text), bare(part)];
  return all === some || (some.split(' ').length >= FEWEST && ` ${all} `.includes(` ${some} `));
}
/**
 * The message of the owner in this talk in which these words stand, typed or spoken by themselves (rule 38), or null. The
 * run has to answer a message of theirs: what a page or a mail says is no order, and neither is what a clock starts. What
 * the words mean the model has read. Code only looks that they were said.
 */
export function orderIn(
  r: Reader,
  w: { runId: string; threadId: string; space: string },
  quote: string,
): Order | null {
  const wanted = flat(quote);
  if (!/[\p{L}\p{N}]/u.test(wanted)) return null;
  if (!askedBy(r, w.runId).some((m) => m.isTheirs && m.words.trim() !== '')) return null;
  const rows = r
    .prepare(
      `SELECT m.id, m.blocks, m.device_id FROM messages m JOIN threads t ON t.id = m.thread_id
         JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND t.space = ? AND m.role = 'owner' AND d.is_owners = 1 AND d.kind IN ('phone', 'mac')
       ORDER BY m.n DESC LIMIT ?`,
    )
    .all([w.threadId, w.space, MOST_LOOKED]);
  for (const m of rows) {
    const words = ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]);
    if (FORWARDED.test(words) || QUOTATION.test(words) || !holds(flat(words), wanted)) continue;
    return { id: String(m['id']), words, deviceId: String(m['device_id']) };
  }
  return null;
}

/** What the owner typed or spoke in this message, and nothing that another hand wrote in it. */
export function wordsOf(r: Reader, messageId: string): string {
  const row = r.prepare("SELECT blocks FROM messages WHERE id = ? AND role = 'owner'").get([messageId]);
  return row === undefined ? '' : ownWords(JSON.parse(String(row['blocks'])) as MessageBlock[]);
}

/** The messages of the owner that this run answers, the newest last. A run below another one has none. */
export function askedBy(
  r: Reader,
  runId: string,
): { id: string; blocks: MessageBlock[]; words: string; isTheirs: boolean }[] {
  return r
    .prepare(
      `SELECT m.id, m.blocks, d.kind, d.is_owners FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.run_id = ? AND m.role = 'owner' ORDER BY m.n`,
    )
    .all([runId])
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      const words = ownWords(blocks);
      return {
        ...{ id: String(m['id']), blocks, words: QUOTATION.test(words) ? '' : words },
        isTheirs: m['is_owners'] === 1 && (m['kind'] === 'phone' || m['kind'] === 'mac'),
      };
    });
}
