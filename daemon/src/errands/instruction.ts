import type { MessageBlock } from '@xinu/proto';
import { wordInBlocks } from '../browser/said-of-sites.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { siteKey } from '../policy/named-sites.ts';
import { isFromOwner } from '../policy/steps.ts';
import type { Errand } from './types.ts';

/** Of the owner's words in this talk, the newest are looked at. */
const MOST_MESSAGES = 200;

type By = NonNullable<Errand['by']>;
interface Said {
  by: By;
  blocks: readonly MessageBlock[];
}
/** What the owner wrote or answered in this talk on a device that is theirs, the newest first. */
function saidIn(r: Reader, threadId: string): Said[] {
  const own = `d.id IN (SELECT id FROM devices WHERE ${IN_HAND})`;
  const messages = r
    .prepare(
      `SELECT m.id, m.device_id, m.blocks, m.created_at FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND m.source = 'owner' AND ${own}
       ORDER BY m.created_at DESC, m.id DESC LIMIT ${MOST_MESSAGES}`,
    )
    .all([threadId])
    .map((row): Said => ({
      by: { device: String(row['device_id']), message: String(row['id']), at: Number(row['created_at']) },
      blocks: JSON.parse(String(row['blocks'])) as MessageBlock[],
    }));
  const answers = r
    .prepare(
      `SELECT c.id, c.resolved_by, c.resolved_at, json_extract(c.body, '$.answer') AS answer
       FROM cards c JOIN devices d ON d.id = c.resolved_by
       WHERE c.thread_id = ? AND c.kind = 'question' AND c.state = 'resolved' AND ${own}
       ORDER BY c.resolved_at DESC LIMIT ${MOST_MESSAGES}`,
    )
    .all([threadId])
    .filter((row) => typeof row['answer'] === 'string')
    .map((row): Said => ({
      by: { device: String(row['resolved_by']), card: String(row['id']), at: Number(row['resolved_at']) },
      blocks: [{ type: 'text', text: String(row['answer']) }],
    }));
  return [...messages, ...answers].sort((a, b) => b.by.at - a.by.at);
}
const isConnected = (r: Reader, space: string, origin: string): boolean =>
  r
    .prepare(
      "SELECT origin_url FROM accounts WHERE space = ? AND kind = 'site' AND state = 'ok' AND paused = 0",
    )
    .all([space])
    .some((a) => siteKey(String(a['origin_url'])) === siteKey(origin));

/**
 * Who gave the order for a form of this site (rule 1): the owner's last word on it in this talk, or for a site that they
 * have connected, the message that this work began with. Null: nobody has, and then the address is only proposed.
 */
export function namedBy(r: Reader, o: { runId: string; origin: string }): By | null {
  const run = readRun(r, o.runId);
  if (!isFromOwner(r, run)) return null;
  const all = saidIn(r, run.threadId);
  for (const { by, blocks } of all) {
    const word = wordInBlocks(blocks, o.origin);
    if (word !== null) return word === 'names' ? by : null;
  }
  const last = all.find((x) => x.by.message !== undefined);
  return last !== undefined && isConnected(r, run.space, o.origin) ? last.by : null;
}
