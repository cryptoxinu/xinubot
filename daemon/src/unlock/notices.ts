import type { NoticeCard } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** One open notice for each of the two, which counts, and never a second beside it. */
export type NoticeCode = 'held_request' | 'who_tried';
const PLACE = { held_request: 'held_requests', who_tried: 'attempts' } as const;

/** On the button of a notice about somebody who can be blocked, and on it once they are. */
export const [BLOCK, UNBLOCK] = ['Block sender', 'Unblock'] as const;

const openCard = (r: Reader, code: NoticeCode): string | null => {
  const row = r
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get([code]);
  return row === undefined ? null : String(row['id']);
};

/** What the owner is asked stands in it, so only a talk of theirs shows it, and no space of a bot has it. */
const LABELS = { spaces: [], private: true, untrusted: true, privateSources: [] };

/** Null: nothing is left to tell, and the notice goes. */
export function tell(
  t: Tx,
  code: NoticeCode,
  text: string | null,
  { id, button }: { id?: string; button?: string } = {},
): void {
  const there = openCard(t, code);
  if (text === null) {
    if (there !== null) t.updateCard(there, { state: 'resolved', resolvedBy: null });
    return;
  }
  const opens: NoticeCard['opens'] = { place: PLACE[code], ...(id === undefined ? {} : { id }) };
  const said: Pick<NoticeCard, 'actions' | 'opens' | 'other'> = {
    actions: button === undefined ? ['open', 'ack'] : ['open', 'other', 'ack'],
    opens,
    ...(button === undefined ? {} : { other: { label: button } }),
  };
  if (there === null) putNotice(t, { code, text, ...said, labels: LABELS });
  else t.updateCard(there, { body: { code, text, ...said } });
}

const MOST = 200;
/** The first words of what was asked, on one line. */
export function short(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length <= MOST ? line : `${line.slice(0, MOST - 1).trimEnd()}…`;
}
