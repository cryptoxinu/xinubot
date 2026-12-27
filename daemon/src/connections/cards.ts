import type { Labels } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { settleOffers } from './offers.ts';
import { allRows, changeRow, findRow, isRoot, partRows, stateOf } from './rows.ts';
import type { Account, ConnectionReason, ConnectionState } from './types.ts';
import { manyNeedYou, nameOf } from './words.ts';

const MANY = 'connections_need_you';
/** More than this at once are one notice that opens the page (rule 20). */
const ONE_BY_ONE = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
/** So long before a sign-in ends the owner hears of it (rule 21). */
export const AHEAD_MS = 3 * DAY_MS;
/** One connection is pushed at most once in this time. */
const PUSH_MS = DAY_MS;

type Trouble = NonNullable<ConnectionState['told']>['of'];

/** What the owner has to do about this row, if it is something that a card asks for. */
function troubleOf(t: Tx, a: Account, now: number): Trouble | null {
  const c = stateOf(a);
  if (a.connection === null || a.paused || a.state === 'removing' || c.inForce === 0) return null;
  // To sign in to a site takes its page, and the run that needs it raises the card together with that (L17).
  if (/^site(?:\.|$)/.test(c.service)) return null;
  if (!isRoot(a)) {
    const suite = findRow(t, c.suite ?? '');
    if (suite === null || suite.paused || suite.state !== 'ok') return null;
  }
  // An access that is missing while the rest works was asked for by something that the owner wanted done.
  if (a.state === 'ok' && c.reason === 'more_access_needed') return c.reason;
  if (!isRoot(a)) return null;
  // The owner is at that consent already, and waits for somebody else.
  if (a.state === 'needs_sign_in') return c.reason === 'admin_must_approve' ? null : (c.reason ?? 'expired');
  return c.deadlines.some((d) => d.at - AHEAD_MS <= now) ? 'ahead' : null;
}
/** When a sign-in that still works ends. */
const endOf = (a: Account, of: Trouble): { ahead?: number } =>
  of === 'ahead' ? { ahead: Math.min(...stateOf(a).deadlines.map((d) => d.at)) } : {};
const reasonOn = (of: Trouble): ConnectionReason => (of === 'ahead' ? 'expired' : of);

function openNotice(t: Tx): { id: string; text: string } | null {
  const row = t
    .prepare(
      `SELECT id, json_extract(body, '$.text') AS text FROM cards
       WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ? ORDER BY +rowid DESC LIMIT 1`,
    )
    .get([MANY]);
  return row === undefined ? null : { id: String(row['id']), text: String(row['text']) };
}
export const isOpen = (r: Reader, card: string | null): boolean =>
  card !== null && r.prepare("SELECT 1 FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined;

/**
 * Brings the cards in line with the rows, in the transaction that changed them. Each connection has at most one open
 * card, one that the owner has put away does not come back for the same trouble, and many are one notice.
 */
export function settleCards(t: Tx, clock: Clock): void {
  settleOffers(t, clock);
  const now = clock.now();
  const rows = allRows(t);
  const wanting = rows.flatMap((a) => {
    const of = troubleOf(t, a, now);
    return of === null ? [] : [{ a, of }];
  });
  const wants = new Set(wanting.map((w) => w.a.id));
  for (const a of rows) {
    const told = a.connection?.told;
    if (told === undefined || wants.has(a.id)) continue;
    if (isOpen(t, told.card)) t.updateCard(told.card ?? '', { state: 'resolved', resolvedBy: null });
    changeRow(t, clock, a.id, { connection: { told: undefined } });
  }

  const many = openNotice(t);
  const isNew = wanting.some(({ a, of }) => {
    const told = a.connection?.told;
    return told === undefined || (told.of === 'ahead' && of !== 'ahead');
  });
  if (many !== null || wanting.length > ONE_BY_ONE) {
    // Without a new trouble a notice that was put away stays away.
    if (many === null && !isNew) return;
    for (const { a, of } of wanting) {
      const told = a.connection?.told;
      if (isOpen(t, told?.card ?? null)) t.updateCard(told?.card ?? '', { state: 'superseded' });
      if (told?.of !== of || told.card !== null) tell(t, clock, a, of, null);
    }
    const text = manyNeedYou(wanting.length);
    if (many === null) putNotice(t, { code: MANY, text, actions: ['open', 'ack'] });
    else if (wanting.length === 0) t.updateCard(many.id, { state: 'resolved', resolvedBy: null });
    else if (many.text !== text)
      t.updateCard(many.id, { body: { code: MANY, text, actions: ['open', 'ack'] } });
    return;
  }

  for (const { a, of } of wanting) {
    const told = a.connection?.told;
    if (told?.of === of) continue;
    const body = {
      ...{ accountId: a.id, reason: reasonOn(of), name: nameOf(a), of: 'connection' as const },
      ...endOf(a, of),
    };
    if (isOpen(t, told?.card ?? null)) {
      t.updateCard(told?.card ?? '', { body });
      tell(t, clock, a, of, told?.card ?? null);
    } else if (told === undefined || told.of === 'ahead') {
      const threadId = noticeThread(t);
      const card =
        threadId === null
          ? null
          : t.putCard({ kind: 'sign_in', threadId, createdBy: 'engine', labels: LABELS, body });
      tell(t, clock, a, of, card);
    } else tell(t, clock, a, of, told.card);
  }
}
const tell = (t: Tx, clock: Clock, a: Account, of: Trouble, card: string | null): void =>
  void changeRow(t, clock, a.id, {
    connection: { told: { card, of, at: a.connection?.told?.at ?? clock.now() } },
  });
/** The card names a row and a reason of ours. Nothing in it came from the account. */
const LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/** For the sender of pushes (L09b): whether this card may ring. It says yes once a day for each connection. */
export function mayPush(t: Tx, clock: Clock, cardId: string): boolean {
  const card = t
    .prepare("SELECT json_extract(body, '$.accountId') AS id FROM cards WHERE id = ?")
    .get([cardId]);
  const a = findRow(t, String(card?.['id']));
  if (a === null) return false;
  const last = a.config['pushedAt'];
  const now = clock.now();
  if (typeof last === 'number' && now - last < PUSH_MS && now >= last) return false;
  t.prepare("UPDATE accounts SET config = json_set(config, '$.pushedAt', ?) WHERE id = ?").run([now, a.id]);
  return true;
}
/** Rows of the parts of a suite with the suite itself; for another row that row alone. */
export const family = (t: Tx, root: Account): Account[] => [root, ...partRows(t, root.id)];
