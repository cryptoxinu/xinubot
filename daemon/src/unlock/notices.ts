import type { NoticeCard } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** One open notice for each of the two, which counts, and never a second beside it. */
export type NoticeCode = 'while_closed' | 'who_tried';
const PLACE = { while_closed: 'closed_requests', who_tried: 'attempts' } as const;

const openCard = (r: Reader, code: NoticeCode): { id: string; at: number; body: string } | null => {
  const row = r
    .prepare(
      `SELECT id, created_at, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get([code]);
  return row === undefined
    ? null
    : { id: String(row['id']), at: Number(row['created_at']), body: String(row['body']) };
};

/** What the owner is asked stands in it, so only a talk of theirs shows it, and no space of a bot has it. */
const LABELS = { spaces: [], private: true, untrusted: true, privateSources: [] };

/** Null: nothing is left to tell, and the notice goes. `since`: one that is older makes way for a new one, which is heard. */
export function tell(t: Tx, code: NoticeCode, text: string | null, id?: string, since = 0): void {
  const there = openCard(t, code);
  if (text === null) {
    if (there !== null) t.updateCard(there.id, { state: 'resolved', resolvedBy: null });
    return;
  }
  const opens: NoticeCard['opens'] = { place: PLACE[code], ...(id === undefined ? {} : { id }) };
  const actions: NoticeCard['actions'] = ['open', 'ack'];
  if (there !== null && there.at >= since) {
    const { text: was } = JSON.parse(there.body) as NoticeCard;
    if (was !== text) t.updateCard(there.id, { body: { code, text, actions, opens } });
    return;
  }
  if (there !== null) t.updateCard(there.id, { state: 'resolved', resolvedBy: null });
  putNotice(t, { code, text, actions, opens, labels: LABELS });
}

const MOST = 200;
/** The first words of what was asked, on one line. */
export function short(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length <= MOST ? line : `${line.slice(0, MOST - 1).trimEnd()}…`;
}
