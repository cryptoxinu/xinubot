import type { DraftCard, JsonObject } from '@xinu/proto';
import { meta } from '../engine/rows.ts';
import { keysUnder, placesUnder } from '../engine/send-keys.ts';
import { partsIn } from '../outbound/series.ts';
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
       WHERE d.state IN ('open', 'prepared', 'expired')
          OR (d.state = 'sending' AND d.channel = 'x'
              AND EXISTS (SELECT 1 FROM send_series s WHERE s.action_id = d.action_id))
       ORDER BY d.id`,
    )
    .all([]);
  const set = t.prepare("UPDATE drafts SET context = ?, state = 'expired', rev = ? WHERE id = ?");
  const remember = t.prepare('UPDATE drafts SET context = ? WHERE id = ?');
  let ended = 0;
  for (const d of all) {
    const isBlank = String(d['text_blob']).startsWith('purged:');
    const context = JSON.parse(String(d['context'])) as Partial<DraftContext>;
    // A draft of the first versions knows nothing of itself, and one that was purged says nothing any more.
    const next =
      isBlank || context.recipients === undefined
        ? context
        : {
            ...without(context, 'notSent', 'canSend', 'copies', 'toGo'),
            ...{ mayHaveGone: true, was: wasOf(key, d, context) },
          };
    // The action still needs its own answer. Later posts could have gone after this backup too.
    if (d['state'] === 'sending') {
      if (next !== context) remember.run([JSON.stringify(next), String(d['id'])]);
      continue;
    }
    const wasOver = d['state'] === 'expired';
    const rev = Number(d['rev']) + (wasOver ? 0 : 1);
    if (!wasOver) ended += 1;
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

/** Keep the earlier copies in place: their positions are part of the ids that an approval names. */
function wasOf(key: string, d: Row, { signature, was = [] }: Partial<DraftContext>): Was[] {
  const target = sendTargetOf(JSON.parse(String(d['target'])) as JsonObject);
  if (target === null || typeof d['text'] !== 'string') return was;
  const bare = d['text'];
  // Restore can run before senders are registered. Only ordinary X posts can form a series.
  const posts =
    target.channel === 'x' && target.edits === undefined && target.byHand === undefined ? partsIn(bare) : [];
  const places = placesUnder(key, target);
  const to = placeOf(String(d['target']), null);
  const known = new Set(was.filter((w) => sameJson(w.places, places)).map((w) => w.text));
  const copies = [...was];
  for (const words of posts.length > 1 ? [bare, ...posts] : [bare]) {
    const full = d['with_signature'] === 1 && signature !== undefined ? `${words}\n\n${signature}` : words;
    const text = keysUnder(key, target, full).textDigest;
    if (known.has(text)) continue;
    known.add(text);
    copies.push({
      ...{ places, text, bare: keysUnder(key, target, words).textDigest },
      ...{ at: Number(d['edited_at']), ...(to === undefined ? {} : { to }) },
    });
  }
  return copies;
}
