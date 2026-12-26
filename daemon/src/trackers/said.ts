import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { FORWARDED, ownWords } from '../memory/pass/own-words.ts';
import { ownWordsIn } from '../runtime/input.ts';

/**
 * The device on which the owner typed or spoke this message in this space (rule 38). Null for a message that another hand
 * has a part in: something pasted, quoted, forwarded or attached, and for one from a program or a device in question.
 */
export function saidOn(r: Reader, messageId: string, space: string): string | null {
  const row = r
    .prepare(
      `SELECT m.blocks, m.device_id, d.kind FROM messages m JOIN threads t ON t.id = m.thread_id
         JOIN devices d ON d.id = m.device_id
       WHERE m.id = ? AND m.role = 'owner' AND t.space = ? AND d.is_owners = 1`,
    )
    .get([messageId, space]);
  if (row === undefined) return null;
  const words = ownWordsIn({ blocks: row['blocks'], kind: row['kind'] });
  if (words === null || FORWARDED.test(words)) return null;
  // Behind a mark of a quotation or inside a fence stand the words of somebody else, typed or not.
  const own = ownWords(JSON.parse(String(row['blocks'])) as MessageBlock[]);
  const letters = (text: string): string => text.replace(/\s+/g, '');
  return letters(own) === letters(words) ? String(row['device_id']) : null;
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
       WHERE m.run_id = ? AND m.role = 'owner' ORDER BY m.id`,
    )
    .all([runId])
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      return {
        ...{ id: String(m['id']), blocks, words: ownWords(blocks) },
        isTheirs: m['is_owners'] === 1 && (m['kind'] === 'phone' || m['kind'] === 'mac'),
      };
    });
}
