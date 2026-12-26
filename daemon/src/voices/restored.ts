import type { DraftCard } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { without } from './without.ts';

/**
 * After a restore from a backup, and after a way back to the copy from before an update: older data cannot know what the
 * owner did after them, and nothing here can tell.
 */
export const MAY_HAVE_GONE =
  'Xinu Bot was set back to older data, and this may have gone since those were saved. Look in what was sent before you send it again.';

/**
 * In the transaction of a restore: every draft that waited in the backup is over, and says from now on that it may have
 * gone since, also after it is opened again and changed, until it goes. One that had expired by then could have been opened
 * again since and sent, so it says so too when it is. What is on its way keeps its place beside its action. How a try from
 * before went, and whether a permission covers it, was said of another time and goes.
 */
export function endDrafts(t: Tx): number {
  const waiting = t
    .prepare(
      `SELECT d.id, d.rev, c.id AS card, c.body FROM drafts d LEFT JOIN cards c ON c.id = d.card_id AND c.state = 'open'
       WHERE d.state IN ('open', 'prepared') AND d.text_blob NOT LIKE 'purged:%'`,
    )
    .all();
  t.prepare(
    `UPDATE drafts SET context = json_set(json_remove(context, '$.notSent', '$.canSend'), '$.mayHaveGone', json('true'))
     WHERE state IN ('open', 'prepared', 'expired') AND text_blob NOT LIKE 'purged:%'
       AND json_type(context) = 'object' AND context <> '{}'`,
  ).run();
  const { changes } = t
    .prepare("UPDATE drafts SET state = 'expired', rev = rev + 1 WHERE state IN ('open', 'prepared')")
    .run();
  for (const { rev, card, body } of waiting) {
    if (card === null) continue;
    const old = JSON.parse(String(body)) as DraftCard;
    const now: DraftCard = {
      ...without(old, 'notSent', 'canSend', 'undoUntil', 'held'),
      ...{ rev: Number(rev) + 1, state: 'expired', earlier: [], mayHaveGone: MAY_HAVE_GONE },
      ...{ grantMaySend: false, noGrant: 'may_have_gone' },
    };
    t.updateCard(String(card), { body: now });
  }
  return changes;
}
