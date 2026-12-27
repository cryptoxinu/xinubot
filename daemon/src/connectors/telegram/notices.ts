import type { Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import type { NoticeAct } from '../../gateway/ports.ts';
import type { Tx } from '../../store/index.ts';
import { giveBackAll } from './bot/store.ts';
import { KEEP_OLDER } from './words.ts';

// What the owner is told of this connection, and the small notes in `cursors` behind it. They go with the account.

export const TOLD = 'telegram_told';
/** With the button that gives back what was set aside. */
export const SET_ASIDE = 'telegram_set_aside';

export function noteOf<T>(r: Reader, account: string, stream: string): T | null {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([account, stream]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as T);
}
export function note(t: Tx, account: string, stream: string, value: object, now: number): void {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([account, stream, JSON.stringify(value), now]);
}

/** In a talk of the space of this account, and in no other. Null while there is none. */
export function tell(
  t: Tx,
  a: Account,
  text: string,
  o: { code?: string; isFromOutside?: true } = {},
): string | null {
  const threadId = noticeThread(t, [a.space]);
  if (threadId === null) return null;
  const labels: Labels = {
    ...{ spaces: [a.space], private: true, untrusted: o.isFromOutside === true },
    privateSources: [a.id],
  };
  const { code = TOLD } = o;
  return putNotice(t, {
    ...{ code, text, labels, threadId },
    ...(code === SET_ASIDE ? { actions: ['other', 'ack'], other: { label: KEEP_OLDER } } : {}),
  });
}
/** What is kept was set aside, for this reason. The button of an earlier card does nothing any more. */
export function tellSetAside(t: Tx, a: Account, text: string, now: number): void {
  t.prepare("DELETE FROM cursors WHERE account_id = ? AND stream GLOB 'card:*'").run([a.id]);
  const card = tell(t, a, text, { code: SET_ASIDE });
  if (card !== null) note(t, a.id, `card:${card}`, {}, now);
}
export const keepOlder: NoticeAct = (t, card) => {
  const row = t.prepare('SELECT account_id FROM cursors WHERE stream = ?').get([`card:${card.id}`]);
  if (row !== undefined) {
    const account = String(row['account_id']);
    giveBackAll(t, account);
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([account, `card:${card.id}`]);
  }
  return 'final';
};
