import type { Labels, NoticeCard } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { openFirst } from '../gateway/open-thread.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';

/** One open notice for each of them, which counts, and never a second beside it. */
export type NoticeCode = 'while_closed' | 'who_tried' | 'routines_go_on';
const PLACE = { while_closed: 'closed_requests', who_tried: 'attempts', routines_go_on: 'routines' } as const;

/** On the button of a notice about somebody who can be blocked, and on it once they are. */
export const [BLOCK, UNBLOCK] = ['Block sender', 'Unblock'] as const;

/** The newest of its kind. `isPutAway`: the owner has said "Got it". */
export function lastNotice(
  r: Reader,
  code: string,
): { id: string; at: number; body: string; from: string[]; isOpen: boolean; isPutAway: boolean } | null {
  const row = r
    .prepare(
      `SELECT id, created_at, body, labels, state, resolved_by FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?
       ORDER BY state = 'open' DESC, rowid DESC LIMIT 1`,
    )
    .get([code]);
  if (row === undefined) return null;
  const isOpen = row['state'] === 'open';
  return {
    ...{ id: String(row['id']), at: Number(row['created_at']), body: String(row['body']) },
    from: (JSON.parse(String(row['labels'])) as Labels).privateSources,
    ...{ isOpen, isPutAway: !isOpen && row['resolved_by'] !== null },
  };
}

/** A notice that must not be lost: where every talk is put away or private, it begins one that each device shows. */
export function putSure(t: Tx, h: Host, n: Parameters<typeof putNotice>[1]): void {
  if (noticeThread(t) === null) openFirst(t, h);
  putNotice(t, n);
}

/** What the owner is asked stands in it, so only a talk of theirs shows it, and no space of a bot has it. */
export const LABELS = { spaces: [], private: true, untrusted: true, privateSources: [] };

/**
 * Null: nothing is left to tell, and the notice goes. `since`: one that is older makes way for a new one, which is heard.
 * `from`: the accounts from which its words came. A card never loses such a label, and goes with the account in a purge, so
 * words from elsewhere get a card of their own.
 */
export function tell(
  t: Tx,
  h: Host,
  code: NoticeCode,
  text: string | null,
  {
    id,
    button,
    since = 0,
    from = [],
  }: { id?: string; button?: string; since?: number; from?: string[] } = {},
): void {
  const last = lastNotice(t, code);
  const there = last?.isOpen === true ? last : null;
  if (text === null) {
    if (there !== null) t.updateCard(there.id, { state: 'resolved', resolvedBy: null });
    return;
  }
  const opens: NoticeCard['opens'] = { place: PLACE[code], ...(id === undefined ? {} : { id }) };
  const said: Pick<NoticeCard, 'actions' | 'opens' | 'other'> = {
    actions: button === undefined ? ['open', 'ack'] : ['open', 'other', 'ack'],
    opens,
    ...(button === undefined ? {} : { other: { label: button } }),
  };
  if (there !== null && there.at >= since && there.from.join() === from.join()) {
    const was = JSON.parse(there.body) as NoticeCard;
    const [isSame, hasButton] = [was.opens?.id === id, was.actions.includes('other')];
    // A button is about one of them, and the owner can have read of another one. The page has a row for each.
    const isShared = button !== undefined && !(isSame && hasButton);
    const now = isShared ? { actions: ['open' as const, 'ack' as const], opens } : said;
    if (was.text !== text || !isSame || (isShared && hasButton))
      t.updateCard(there.id, { body: { code, text, ...now } });
    return;
  }
  if (there !== null) t.updateCard(there.id, { state: 'resolved', resolvedBy: null });
  putSure(t, h, { code, text, ...said, labels: { ...LABELS, privateSources: from } });
}

const MOST = 200;
/** The first words of what was asked, on one line. */
export function short(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length <= MOST ? line : `${line.slice(0, MOST - 1).trimEnd()}…`;
}
