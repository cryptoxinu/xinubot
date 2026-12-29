import type { Labels } from '@xinu/proto';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Clock } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import type { SystemId } from '../../systems/rows.ts';
import type { ToolContext } from '../types.ts';

/** A draft that has passed its checks, with the button that puts it in force. */
export const KEEP = 'system_keep';
/** What a bot did with a system, with Undo. */
export const MADE = 'system_made';

/** What the button of a card is about. It is kept with it and gone with the system. */
const stream = (cardId: string): string => `card:${cardId}`;
function remember(t: Tx, clock: Clock, { bot, slug }: SystemId, cardId: string, kept: string): void {
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([`sys:${bot}/${slug}`, stream(cardId), kept, clock.now()]);
}
export function behind(t: Tx, cardId: string): (SystemId & { kept: string }) | null {
  const row = t
    .prepare("SELECT account_id, position FROM cursors WHERE stream = ? AND account_id GLOB 'sys:*'")
    .get([stream(cardId)]);
  const [, bot, slug] = /^sys:([^/]+)\/(.+)$/.exec(String(row?.['account_id'] ?? '')) ?? [];
  return bot === undefined || slug === undefined ? null : { bot, slug, kept: String(row?.['position']) };
}

/** The draft that a talk has tried last, so that its next word is about that one and not about a newer one of another talk. */
const tried = (threadId: string): string => `tried:${threadId}`;
export function rememberTried(
  t: Tx,
  clock: Clock,
  { bot, slug }: SystemId,
  threadId: string,
  digest: string,
): void {
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([`sys:${bot}/${slug}`, tried(threadId), digest, clock.now()]);
}
export function lastTried(r: Reader, { bot, slug }: SystemId, threadId: string): string | null {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([`sys:${bot}/${slug}`, tried(threadId)]);
  return row === undefined ? null : String(row['position']);
}

interface About {
  id: SystemId;
  ctx: Pick<ToolContext, 'threadId' | 'runId'>;
  labels: Labels;
}
/** An offer that a newer one, or the answer to it, has overtaken has no button any more. */
export function closeOffers(t: Tx, { bot, slug }: SystemId): void {
  const open = t
    .prepare(
      `SELECT c.id FROM cards c JOIN cursors k ON k.stream = 'card:' || c.id
       WHERE k.account_id = ? AND c.state = 'open' AND json_extract(c.body, '$.code') = ?`,
    )
    .all([`sys:${bot}/${slug}`, KEEP]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}
export function offerKeep(t: Tx, clock: Clock, o: About & { digest: string; text: string }): void {
  closeOffers(t, o.id);
  const card = putNotice(t, {
    ...{ code: KEEP, text: o.text, actions: ['other', 'ack'], other: { label: 'Keep' } },
    ...{ threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  if (card !== null) remember(t, clock, o.id, card, o.digest);
}

/** What the button that lets a system go on needs: with which version. */
export const rememberOffer = (t: Tx, clock: Clock, s: SystemId & { digest: string }, cardId: string): void =>
  remember(t, clock, s, cardId, s.digest);

export type Did = 'installed' | 'paused' | 'rolled_back' | 'removed';
const WORDS: Readonly<Record<Did, string>> = {
  installed: 'runs now',
  paused: 'was paused',
  rolled_back: 'is back at the version before',
  removed: 'was removed',
};
/** The owner sees what a bot did, and one tap takes it back. */
export function tellDid(
  t: Tx,
  clock: Clock,
  o: About & { did: Did; digest: string; name: string; more?: string },
): void {
  const why = o.labels.untrusted ? ' It was done while something from outside was being read.' : '';
  const card = putNotice(t, {
    ...{ code: MADE, text: `“${o.name}” ${WORDS[o.did]}.${o.more === undefined ? '' : ` ${o.more}`}${why}` },
    ...{ actions: ['undo', 'ack'], threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  if (card !== null) remember(t, clock, o.id, card, JSON.stringify({ did: o.did, digest: o.digest }));
}
export const didOf = (kept: string): { did: Did; digest: string } =>
  JSON.parse(kept) as { did: Did; digest: string };
