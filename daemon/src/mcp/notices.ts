import type { Reader } from '../engine/rows.ts';
import { putNotice } from '../engine/health.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { Server } from './rows.ts';

const DAY_MS = 24 * 60 * 60_000;
/** One kind of news of one server, so that each has one card at a time. */
const NEWS = [
  'connector_changed',
  'connector_stopped',
  'connector_files_changed',
  'connector_restless',
] as const;
export type News = (typeof NEWS)[number];
const codeOf = (kind: News, server: string): string => `${kind}.${server}`;

/**
 * One card at a time for each kind of news of a server, and at most one a day. False: it was not said now. The app finds
 * the server in the code and offers what helps.
 */
export function tellOwner(t: Tx, clock: Clock, s: Server, kind: News, text: string): boolean {
  const code = codeOf(kind, s.server);
  const last = t
    .prepare(
      `SELECT state, created_at FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get([code]);
  if (last?.['state'] === 'open') return true;
  // The owner lets a paused one go on by a signature, so each pause is news.
  const isSoon = last !== undefined && clock.now() - Number(last['created_at']) < DAY_MS;
  if (isSoon && kind !== 'connector_restless') return false;
  return putNotice(t, { code, text: t.clean(text, null), actions: ['ack'] }) !== null;
}
const openOf = (r: Reader, codes: readonly string[]): string[] =>
  r
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(codes)])
    .map((x) => String(x['id']));
/** What the card spoke of is over. */
export function dropNews(t: Tx, servers: readonly string[], kinds: readonly News[] = NEWS): void {
  for (const id of openOf(
    t,
    servers.flatMap((server) => kinds.map((k) => codeOf(k, server))),
  ))
    t.updateCard(id, { state: 'resolved', resolvedBy: null });
}
