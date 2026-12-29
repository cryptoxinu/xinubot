import type { DraftCard, JsonObject } from '@xinu/proto';
import { meta } from '../engine/rows.ts';
import { keysUnder, placesUnder } from '../engine/send-keys.ts';
import { placeOf } from '../policy/card-words.ts';
import { sameJson, sendTargetOf } from '../policy/case.ts';
import type { Row, Tx } from '../store/index.ts';
import type { DraftContext, Was } from './types.ts';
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
 * again since and sent, so it says so too, now and when it is. What it was is written down for good, as the owner can make
 * another message of it. What is on its way keeps its place beside its action. How a try from before went, and whether a
 * permission covers it, was said of another time and goes.
 */
export function endDrafts(t: Tx): number {
  const key = meta(t, 'digest_key') ?? '';
  const all = t
    .prepare(
      `SELECT d.*, c.id AS card, c.body, c.body ->> 'text' AS text
       FROM drafts d LEFT JOIN cards c ON c.id = d.card_id AND c.state IN ('open', 'expired')
       WHERE d.state IN ('open', 'prepared', 'expired') ORDER BY d.id`,
    )
    .all([]);
  const set = t.prepare("UPDATE drafts SET context = ?, state = 'expired', rev = ? WHERE id = ?");
  let ended = 0;
  for (const d of all) {
    const wasOver = d['state'] === 'expired';
    const rev = Number(d['rev']) + (wasOver ? 0 : 1);
    if (!wasOver) ended += 1;
    const isBlank = String(d['text_blob']).startsWith('purged:');
    const context = JSON.parse(String(d['context'])) as Partial<DraftContext>;
    // A draft of the first versions knows nothing of itself, and one that was purged says nothing any more.
    const next =
      isBlank || context.recipients === undefined
        ? context
        : {
            ...without(context, 'notSent', 'canSend', 'copies', 'toSign'),
            ...{ mayHaveGone: true, was: withThis(context.was ?? [], wasOf(key, d, context)) },
          };
    set.run([JSON.stringify(next), rev, String(d['id'])]);
    if (d['card'] === null || isBlank) continue;
    const now: DraftCard = {
      ...without(
        JSON.parse(String(d['body'])) as DraftCard,
        'notSent',
        'canSend',
        'undoUntil',
        'held',
        'ordered',
      ),
      ...{ rev, state: 'expired', earlier: [], mayHaveGone: MAY_HAVE_GONE },
      ...{ grantMaySend: false, noGrant: 'may_have_gone' },
    };
    t.updateCard(String(d['card']), { body: now });
  }
  return ended;
}

/** The message that a draft is now, without a word of it but to whom. Null: nobody can say any more. */
function wasOf(key: string, d: Row, { signature }: Partial<DraftContext>): Was | null {
  const target = sendTargetOf(JSON.parse(String(d['target'])) as JsonObject);
  if (target === null || typeof d['text'] !== 'string') return null;
  const bare = d['text'];
  const text = d['with_signature'] === 1 && signature !== undefined ? `${bare}\n\n${signature}` : bare;
  const to = placeOf(String(d['target']), null);
  return {
    ...{ places: placesUnder(key, target), text: keysUnder(key, target, text).textDigest },
    bare: keysUnder(key, target, bare).textDigest,
    ...{ at: Number(d['edited_at']), ...(to === undefined ? {} : { to }) },
  };
}
/** What it was at a restore before this one stays as it is, and its place in the list with it. */
const withThis = (before: readonly Was[], now: Was | null): Was[] =>
  now === null || before.some((w) => w.text === now.text && sameJson(w.places, now.places))
    ? [...before]
    : [...before, now];
