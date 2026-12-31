import { sha256Hex } from '@xinu/proto/signing';
import { putNotice } from '../../engine/health.ts';
import type { Tx } from '../../store/index.ts';

function notice(t: Tx, code: string) {
  return t
    .prepare(
      "SELECT id, state, body ->> '$.text' AS text FROM cards WHERE kind='notice' AND body ->> '$.code'=? ORDER BY rowid DESC LIMIT 1",
    )
    .get([code]);
}

function close(t: Tx, code: string): void {
  const row = notice(t, code);
  if (row?.['state'] === 'open') t.updateCard(String(row['id']), { state: 'resolved', resolvedBy: null });
}

export function setupNotice(t: Tx, threadId: string, ownId: string, revision: number, ready: boolean): void {
  const code = 'text_setup_' + sha256Hex(JSON.stringify([ownId, revision]));
  if (ready) return close(t, code);
  if (notice(t, code)) return;
  putNotice(t, {
    threadId,
    code,
    actions: ['open', 'ack'],
    opens: { place: 'routines' },
    text: 'Scheduled texts are paused. I could not match all the chats, words and times to one order. Check Messages and update the routine with each destination, the wording and when to send.',
  });
}

/** A push is offered only for card.created. Expiry changes the words in place. */
export function renewalNotice(t: Tx, threadId: string, work: string, ended: boolean, offered: boolean): void {
  const code = 'text_renew_' + work;
  const row = notice(t, code);
  const text = ended
    ? 'Your scheduled text order ended. Open Text orders and sign the renewal to start again.'
    : 'Your scheduled text order ends within a day. Open Text orders and sign the renewal to keep sending.';
  if (row?.['state'] === 'open') {
    if (row['text'] !== text) t.updateCard(String(row['id']), { body: { code, text, actions: ['ack'] } });
  } else if (offered) putNotice(t, { threadId, code, text });
}

export function closeRenewal(t: Tx, id: string): void {
  const row = t.prepare('SELECT work FROM text_orders WHERE id=? AND renewal=1').get([id]);
  if (row) close(t, 'text_renew_' + String(row['work']));
}
