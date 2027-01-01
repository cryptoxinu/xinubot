import type { MessageBlock } from '@xinu/proto';
import { type Reader, readRun } from '../engine/rows.ts';
import { openTo } from '../memory/pass/own-messages.ts';
import { ownParts } from '../policy/named-sites.ts';

const MOST_MESSAGES = 200;
const MOST_CHARS = 300;
/** Words that many businesses have in their names: one of them alone names none. */
const COMMON = new Set(
  (
    'the and for with our your new old city town house home shop store center centre office group company corp inc llc ltd ' +
    'restaurant ristorante trattoria osteria pizzeria pizza cafe caffe coffee bar bistro grill kitchen diner eatery bakery ' +
    'deli food table hotel inn salon spa hair nail nails barber beauty studio gym fitness yoga dental dentist dentistry ' +
    'clinic doctor medical care health vet veterinary animal pet auto car repair garage service services tire tires ' +
    'cleaners laundry florist flowers pharmacy books market place street avenue road north south east west main best good ' +
    'great big little san santa los las york'
  ).split(' '),
);

/** Small letters without accents. What stands between two words is one blank. */
export const plainWords = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether this text names the business: by a word that is its own, or by all of its name when it has none. */
export function namesBusiness(text: string, business: string): boolean {
  const said = plainWords(text);
  const name = plainWords(business);
  const own = name.filter((w) => w.length >= 3 && !COMMON.has(w));
  if (own.length > 0) return own.some((w) => said.includes(w));
  return name.length > 0 && ` ${said.join(' ')} `.includes(` ${name.join(' ')} `);
}

/**
 * What the owner's own devices have said in the thread of this run and in the one of its task, the newest first. What they
 * said there for one model alone that never answered is not for the one that calls (R-736).
 */
function ownWordsIn(r: Reader, runId: string): { at: number; text: string }[] {
  const run = readRun(r, runId);
  const threads = [run.threadId, readRun(r, run.rootId).threadId];
  const rows = r
    .prepare(
      `SELECT m.id, m.blocks, m.created_at FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'
         AND d.is_owners = 1
       ORDER BY m.n DESC LIMIT ?`,
    )
    .all([...threads, MOST_MESSAGES]);
  const open = openTo(
    r,
    [runId, run.rootId],
    rows.map((m) => String(m['id'])),
  );
  const messages = rows
    .filter((m) => open.has(String(m['id'])))
    .map((m) => ({
      at: Number(m['created_at']),
      text: (JSON.parse(String(m['blocks'])) as MessageBlock[]).flatMap(ownParts).join(' ').trim(),
    }));
  // A choice that the owner tapped is their word too: "Which of these two?"
  const chosen = r
    .prepare(
      `SELECT c.resolved_at, json_extract(c.body, '$.answer') AS answer
       FROM cards c JOIN devices d ON d.id = c.resolved_by
       WHERE c.thread_id IN (?, ?) AND c.kind = 'question' AND c.state = 'resolved' AND d.kind <> 'cli'
         AND d.is_owners = 1 AND json_type(c.body, '$.answer') = 'text'
       ORDER BY c.resolved_at DESC LIMIT ?`,
    )
    .all([...threads, MOST_MESSAGES])
    .map((c) => ({ at: Number(c['resolved_at']), text: String(c['answer']) }));
  return [...messages, ...chosen].filter((x) => x.text !== '').sort((a, b) => b.at - a.at);
}

/** The words of the owner that name this business; null: nobody but the bot, a page or a mail has named it. */
export function orderFor(r: Reader, runId: string, business: string): string | null {
  const said = ownWordsIn(r, runId).find((x) => namesBusiness(x.text, business));
  return said === undefined ? null : said.text.slice(0, MOST_CHARS);
}
