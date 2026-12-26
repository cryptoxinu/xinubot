import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { saidIn } from '../../runtime/history.ts';
import { messageParts } from '../../runtime/input.ts';
import { orderIn } from './order-words.ts';

/** What the owner has allowed a bot to be told: with an order in their own words, and with a yes on a card (R-543). */
export interface Allowed {
  /** Their messages of that chat in which they send that bot to work. What such a one names, the bot may be told. */
  orders: string[];
  /** The facts that a card has told of which they allowed. */
  facts: ReadonlySet<string>;
}

/** What the owner has typed or spoken in a message, and nothing that was pasted, quoted, attached or shown to them. */
export const wordsOfOwner = (blocks: unknown): string =>
  saidIn(messageParts(JSON.parse(String(blocks)) as MessageBlock[]))
    .flatMap(({ by, text }) => (by === 'owner' ? [text] : []))
    .join('\n');

/** An order of theirs is among the last messages of a chat. Whatever is older asks once more. */
const LOOKED_AT = 500;

/** The number of the last message that a chat had by this event, or 0. What has a higher one was said after it. */
export const lastBy = (r: Reader, threadId: string, seq: number): number =>
  Number(
    r
      .prepare(
        `SELECT m.n FROM events e JOIN messages m ON m.id = e.payload ->> '$.message.id'
         WHERE e.thread_id = ? AND e.type = 'message.created' AND e.seq <= ? ORDER BY e.seq DESC LIMIT 1`,
      )
      .get([threadId, seq])?.['n'] ?? 0,
  );

/**
 * What the owner has allowed since they last said that something stays here, in this chat or for the whole space
 * (`since`, the number of an event). The newest word counts, whatever the clock showed. A yes has the number of the last
 * event before it, so one that came after that word has at least the number of the word.
 */
export function allowedBy(
  r: Reader,
  threadId: string,
  to: { bot: string; space: string },
  { names, since }: { names: readonly string[]; since: number },
): Allowed {
  const orders = r
    .prepare(
      // A program can write as a command line (R-264), and a device that another one let in may not be theirs (R-541).
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND m.run_id IS NOT NULL AND m.n > ?
         AND d.kind IN ('phone', 'mac') AND d.is_owners = 1
       ORDER BY m.n DESC LIMIT ${LOOKED_AT}`,
    )
    .all([threadId, lastBy(r, threadId, since)])
    .flatMap((m) => orderIn(wordsOfOwner(m['blocks']), names) ?? []);
  const facts = r
    .prepare(
      `SELECT DISTINCT f.value AS id FROM actions a JOIN approvals p ON a.authorised_by = 'approval:' || p.id,
         json_each(a.target, '$.facts') f
       WHERE a.tool IN ('consult_bot', 'spawn_task', 'task') AND a.target ->> 'tells' = 1
         AND a.target ->> 'bot' = ? AND coalesce(a.target ->> 'space', a.space) = ?
         AND p.decision <> 'deny' AND p.seq >= ?
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = p.device_id AND d.is_owners = 0)`,
    )
    .all([to.bot, to.space, since]);
  return { orders, facts: new Set(facts.map((f) => String(f['id']))) };
}
