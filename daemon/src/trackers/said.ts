import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { FORWARDED, ownWords, sentencesOf } from '../memory/pass/own-words.ts';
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
  /** The card on which they said yes to it, when no words of theirs did. */
  card?: string;
}
const bare = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** Whether these are whole sentences of a text that follow each other, with nothing cut off before or behind them. */
function areSentencesOf(text: string, quote: string): boolean {
  const all = sentencesOf(text).map((s) => bare(s.text));
  return all.some((_, from) => {
    let words = '';
    for (const next of all.slice(from)) {
      words = `${words} ${next}`.trim();
      if (words === quote) return true;
      if (words.length > quote.length) return false;
    }
    return false;
  });
}
/**
 * The message of the owner that this run answers and in which these words stand as whole sentences, typed or spoken by
 * themselves (rule 38), or null. What a page or a mail says is no order, neither is what a clock starts, and what the
 * owner said earlier in the talk was about something else. What the words mean the model has read.
 * This gives way to the judge of orders (`ownerOrder`) once that has joined.
 */
export function orderIn(r: Reader, runId: string, quote: string): Order | null {
  const wanted = bare(quote);
  if (wanted === '') return null;
  const from = askedBy(r, runId).findLast((m) => m.isTheirs && areSentencesOf(m.words, wanted));
  return from?.deviceId == null ? null : { id: from.id, words: from.words, deviceId: from.deviceId };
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
): { id: string; blocks: MessageBlock[]; words: string; isTheirs: boolean; deviceId: string | null }[] {
  return r
    .prepare(
      `SELECT m.id, m.blocks, m.device_id, d.kind, d.is_owners FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.run_id = ? AND m.role = 'owner' ORDER BY m.n`,
    )
    .all([runId])
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      const words = ownWords(blocks);
      return {
        ...{ id: String(m['id']), blocks, words: QUOTATION.test(words) ? '' : words },
        isTheirs: m['is_owners'] === 1 && (m['kind'] === 'phone' || m['kind'] === 'mac'),
        deviceId: typeof m['device_id'] === 'string' ? m['device_id'] : null,
      };
    });
}
