import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { ownAddressesIn, ownMessages, plainAddress } from '../../web/address-record.ts';

// Who named the link of a plug-in, and whether its sheet has been up already. What the owner meant by their words is
// nothing that code could tell, and it need not: the sheet installs nothing, and says whose link it is.

/** One spelling for the address of a repository, with a stroke or `.git` at its end or without. */
const plainLink = (url: string): string | null =>
  plainAddress(url)
    ?.href.replace(/\/+$/, '')
    .replace(/\.git$/, '') ?? null;
const hasLink = (blocks: MessageBlock[], link: string): boolean =>
  ownAddressesIn(blocks).some((u) => plainLink(u.href) === link);

/**
 * `owner` when that very link stands in a message that they wrote in this talk. `source` is what the record of addresses
 * says, and there the owner counts also for a page above or below theirs, which is `near` here: the bot chose this one.
 */
export function namedBy(r: Reader, threadId: string, url: string, source: string | null): string | null {
  const link = plainLink(url);
  if (link !== null && ownMessages(r, { threadId }).some((m) => hasLink(m, link))) return 'owner';
  return source === 'owner' ? 'near' : source;
}

/** What two calls have in common that ask for the same thing. */
export const wishOf = (url: string, version = ''): string => `${plainLink(url) ?? url} ${version}`.trim();

/**
 * Whether this very wish waits in this talk already, or was declined there. Null: it may be put before the owner.
 * `isAskedAnew`: the bot says that the owner has asked for it since, which only another message of theirs can have done. So
 * no text that a bot reads puts up a second sheet in one run.
 */
export function standing(
  r: Reader,
  run: Run,
  wish: string,
  isAskedAnew: boolean,
): 'waits_already' | 'declined' | null {
  const last = r
    .prepare(
      `SELECT state, source ->> '$.runId' AS run FROM proposals
       WHERE kind = 'extension' AND source ->> '$.threadId' = ? AND source ->> '$.wish' = ? ORDER BY id DESC LIMIT 1`,
    )
    .get([run.threadId, wish]);
  if (last === undefined || (isAskedAnew && last['run'] !== run.id)) return null;
  return last['state'] === 'open' ? 'waits_already' : last['state'] === 'rejected' ? 'declined' : null;
}
