import type { EarlierCopy, JsonObject, SendTarget } from '@xinu/proto';
import { type Reader, meta } from '../engine/rows.ts';
import { keysUnder } from '../engine/send-keys.ts';
import { type SendKeys, handleOf, recipientsOf, sendTargetOf } from './case.ts';
import type { StoredFacts } from './types.ts';

export const DUPLICATE_WINDOW_MS = 24 * 60 * 60_000;
/** From this many people on, one text asks (07, section 11). */
const SAME_TEXT_PEOPLE = 5;

export type DuplicateRule = 'dup.unresolved' | 'dup.other_text' | 'dup.recent' | 'dup.other_target';
export interface Copy extends EarlierCopy {
  rule: DuplicateRule;
}
export interface SendId extends SendKeys {
  intentId: string;
  /** The action that is judged, which is no copy of itself. */
  actionId: string | null;
}

/**
 * It had its yes when a backup was made, and a restore has ended it: it can have gone after that backup (R-102). Nobody
 * ever settles it, so it counts for the same message alone.
 */
const MAY_HAVE_GONE = "state = 'expired' AND state_reason = 'restore' AND authorised_by LIKE 'approval:%'";

/**
 * Other sends of the same thing, whatever run, bot or draft made them (R-102): of the same intent, or to the same
 * place. A hand-off to the owner's own Messages counts by its state (R-130).
 */
export function earlierCopies(r: Reader, s: SendId, now: number): Copy[] {
  const since = now - DUPLICATE_WINDOW_MS;
  const rows = r
    .prepare(
      `SELECT id, state, target_key, text_digest, intent_id, state = 'confirmed' AS done,
         CASE state WHEN 'confirmed' THEN ifnull(confirmed_at, created_at) ELSE ifnull(dispatched_at, created_at) END AS at
       FROM actions
       WHERE (target_key = :target OR intent_id = :intent) AND target_key IS NOT NULL AND id <> :self
         AND (state IN ('dispatched', 'unconfirmed')
           OR (${MAY_HAVE_GONE} AND (intent_id = :intent OR text_digest = :text))
           OR (state = 'confirmed' AND ifnull(confirmed_at, created_at) > :since))
       UNION ALL
       SELECT id, state, target_key, text_digest, intent_id, state IN ('reported', 'seen') AS done,
         CASE WHEN state IN ('reported', 'seen') THEN ifnull(ended_at, at) ELSE at END AS at
       FROM handoffs
       WHERE (target_key = :target OR intent_id = :intent)
         AND (state IN ('open', 'unknown') OR (state IN ('reported', 'seen') AND ifnull(ended_at, at) > :since))
       ORDER BY at, id`,
    )
    .all({
      ...{ target: s.targetKey, intent: s.intentId, text: s.textDigest },
      ...{ self: s.actionId ?? '', since },
    });
  const sent = rows.flatMap((row): Copy[] => {
    const same = row['intent_id'] === s.intentId || row['text_digest'] === s.textDigest;
    const rule = ruleOf(row['target_key'] === s.targetKey, same, row['done'] === 1);
    return rule === null
      ? []
      : [{ id: String(row['id']), state: String(row['state']), at: Number(row['at']), rule }];
  });
  return [...sent, ...fromOlderData(r, s)];
}

/**
 * Drafts that a restore or a way back has brought back: the owner can have sent each since that copy was made, and in the
 * copy nothing had its yes. So the same message asks again before it goes. One that had its yes is there by its action.
 */
function fromOlderData(r: Reader, s: SendId): Copy[] {
  const rows = r
    .prepare(
      `SELECT d.id, d.intent_id, d.target, d.edited_at AS at, c.body ->> 'text' AS text,
         CASE d.with_signature WHEN 1 THEN d.context ->> 'signature' END AS signature
       FROM drafts d JOIN cards c ON c.id = d.card_id
       WHERE d.context ->> 'mayHaveGone' = 1 AND d.state <> 'sent' AND d.text_blob NOT LIKE 'purged:%'
         AND NOT EXISTS (SELECT 1 FROM actions WHERE intent_id = d.intent_id AND ${MAY_HAVE_GONE})
       ORDER BY d.edited_at, d.id`,
    )
    .all([]);
  const key = rows.length === 0 ? '' : (meta(r, 'digest_key') ?? '');
  return rows.flatMap((row): Copy[] => {
    const target = sendTargetOf(JSON.parse(String(row['target'])) as JsonObject);
    if (target === null) return [];
    const block = row['signature'];
    const text = typeof block === 'string' ? `${String(row['text'])}\n\n${block}` : String(row['text']);
    const own = keysUnder(key, target, text);
    const isSame = own.targetKey === s.targetKey && own.textDigest === s.textDigest;
    if (row['intent_id'] !== s.intentId && !isSame) return [];
    return [{ id: String(row['id']), state: 'expired', at: Number(row['at']), rule: 'dup.unresolved' }];
  });
}

function ruleOf(sameTarget: boolean, sameThing: boolean, done: boolean): DuplicateRule | null {
  if (!sameTarget) return 'dup.other_target';
  if (done) return sameThing ? 'dup.recent' : null;
  return sameThing ? 'dup.unresolved' : 'dup.other_text';
}

/** Whether this text would reach the fifth person within a day. */
export const reachesTooMany = (...of: Parameters<typeof peopleReached>): boolean =>
  peopleReached(...of) >= SAME_TEXT_PEOPLE;
/** How many people this text would have reached within a day. Counted from what was sent, never from a counter. */
export function peopleReached(
  r: Reader,
  s: SendId,
  mine: readonly { account: string; handle: string }[],
  now: number,
): number {
  const rows = r
    .prepare(
      `SELECT target, target_key, facts FROM actions
       WHERE text_digest = ? AND id <> ? AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND ifnull(dispatched_at, created_at) > ?`,
    )
    .all([s.textDigest, s.actionId ?? '', now - DUPLICATE_WINDOW_MS]);
  const people = new Set(mine.map((p) => JSON.stringify([p.account, handleOf(p.handle)])));
  for (const row of rows) {
    const target = JSON.parse(String(row['target'])) as Record<string, never>;
    // A purge took the names; the place still counts once.
    const send: SendTarget | null = 'purged' in target ? null : sendTargetOf(target);
    const { recipients = [] } = JSON.parse(String(row['facts'])) as Partial<StoredFacts>;
    const reached = recipientsOf(send, recipients);
    if (reached.length === 0) people.add(String(row['target_key']));
    for (const p of reached) people.add(JSON.stringify([p.account, p.handle]));
  }
  return people.size;
}
