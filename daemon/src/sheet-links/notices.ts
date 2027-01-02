import type { NoticeAction, NoticeCard } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { sourceOf } from '../trackers/query.ts';
import { sourceRef } from '../connections/registry.ts';
import { type Link, isOnline } from './link.ts';

export const isOpen = (r: Reader, cardId: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([cardId]) !== undefined;
/** What it says is not true any more. */
export function resolve(t: Tx, cardId: string | null): void {
  if (cardId !== null && isOpen(t, cardId)) t.updateCard(cardId, { state: 'resolved', resolvedBy: null });
}

/** The open cards of this kind that tell of the tracker, the oldest first. */
export const openOf = (
  r: Reader,
  { space, collection }: Pick<Link, 'space' | 'collection'>,
  code: string,
): string[] =>
  r
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND body ->> 'code' = ?
         AND EXISTS (SELECT 1 FROM json_each(labels, '$.privateSources') s WHERE s.value = ?) ORDER BY rowid`,
    )
    .all([code, sourceOf({ space, slug: collection })])
    .map((x) => String(x['id']));

/**
 * Where the owner asked for the link, while that chat is there, else where notices of its space go. What a private chat had
 * asked for is told there alone, also when it was put away.
 */
export function tell(
  t: Tx,
  link: Pick<Link, 'space' | 'collection' | 'threadId'> & Partial<Pick<Link, 'file'>>,
  w: {
    code: string;
    text: string;
    actions: NoticeAction[];
    /** With the action `other`: what that button says. */
    other?: NoticeCard['other'];
    isFromOutside?: true;
  },
): string | null {
  const { space, collection, threadId, file } = link;
  const isThere =
    threadId !== null &&
    t
      .prepare('SELECT 1 AS n FROM threads WHERE id = ? AND (archived_at IS NULL OR private_to IS NOT NULL)')
      .get([threadId]) !== undefined;
  const at = isThere ? threadId : noticeThread(t, [space]);
  if (at === null) return null;
  // The name of a file of the owner stands in it. A purge finds it by its tracker, also when the link is long gone.
  const from = file !== undefined && isOnline(file) ? [sourceRef(file.account, file.fileId)] : [];
  const privateSources = [...from, sourceOf({ space, slug: collection })];
  const untrusted = w.isFromOutside === true;
  const labels = { ...NONE, spaces: [space], private: true, untrusted, privateSources };
  const { code, text, actions, other } = w;
  return putNotice(t, {
    ...{ code, text, actions, labels, threadId: at },
    ...(other === undefined ? {} : { other }),
  });
}
