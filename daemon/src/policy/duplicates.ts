import { createHash } from 'node:crypto';
import type { EarlierCopy, JsonObject, SendTarget } from '@xinu/proto';
import { UNKNOWN_TEXT, forOrder, pressOf } from '../connectors/x/claims.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { placesUnder } from '../engine/send-keys.ts';
import type { Row } from '../store/index.ts';
import { type Case, type SendKeys, handleOf, recipientsOf, sendTargetOf } from './case.ts';
import type { StoredFacts } from './types.ts';

export const DUPLICATE_WINDOW_MS = 24 * 60 * 60_000;
/** From this many people on, one text asks (07, section 11). */
const SAME_TEXT_PEOPLE = 5;

export type DuplicateRule = 'dup.unresolved' | 'dup.other_text' | 'dup.recent' | 'dup.other_target';
export interface Copy extends EarlierCopy {
  rule: DuplicateRule;
}
export interface SendId extends SendKeys {
  /**
   * The digest of the text without the block below it, of a draft. The block can be another one by now, or be switched off, and
   * what the owner says above it is the same.
   */
  bare: string | null;
  intentId: string;
  /** The action that is judged, which is no copy of itself. */
  actionId: string | null;
  /** To whom. Null where the stored key alone can say it: after a purge, and through a desktop application. */
  send: SendTarget | null;
  /** Since when a draft says what it says. Without it no post in other words counts. */
  writtenAt?: number;
}

/**
 * It had its yes when a backup was made, and a restore has ended it: it can have gone after that backup (R-102). Nobody
 * ever settles it, so it counts for the same message alone.
 */
const MAY_HAVE_GONE =
  "state = 'expired' AND state_reason = 'restore' AND (authorised_by LIKE 'approval:%' OR authorised_by LIKE 'answer:%')";
/** As many as one yes can name (`ApprovalBody.despite`). */
const MOST_NAMED = 100;

/**
 * Other sends of the same thing, whatever run, bot or draft made them (R-102): of the same intent, or to the same
 * place. A hand-off to the owner's own Messages counts by its state (R-130). Never more than one yes can name.
 */
export function earlierCopies(r: Reader, s: SendId, now: number): Copy[] {
  const since = now - DUPLICATE_WINDOW_MS;
  const key = meta(r, 'digest_key') ?? '';
  const places = [...new Set([s.targetKey, ...(s.send === null ? [] : placesUnder(key, s.send))])];
  const rows = r
    .prepare(
      `SELECT id, state, target, target_key, text_digest, facts ->> 'bare' AS bare, intent_id, state = 'confirmed' AS done,
         CASE state WHEN 'confirmed' THEN ifnull(confirmed_at, created_at) ELSE ifnull(dispatched_at, created_at) END AS at
       FROM actions
       WHERE target_key IS NOT NULL AND id <> :self
         AND (state IN ('dispatched', 'unconfirmed')
           OR ((intent_id = :intent OR text_digest IN (:text, :bare) OR facts ->> 'bare' IN (:text, :bare))
             AND (${MAY_HAVE_GONE} OR (state = 'confirmed' AND ifnull(confirmed_at, created_at) > :since))))
       UNION ALL
       SELECT id, state, '{}', target_key, text_digest, NULL, intent_id, state IN ('reported', 'seen') AS done,
         CASE WHEN state IN ('reported', 'seen') THEN ifnull(ended_at, at) ELSE at END AS at
       FROM handoffs
       WHERE (target_key IN (SELECT value FROM json_each(:places)) OR intent_id = :intent)
         AND (state IN ('open', 'unknown') OR (state IN ('reported', 'seen') AND ifnull(ended_at, at) > :since))
       ORDER BY at, id`,
    )
    .all({
      ...{ places: JSON.stringify(places), intent: s.intentId, text: s.textDigest, bare: s.bare },
      ...{ self: s.actionId ?? '', since },
    });
  // An older version stored its key for each way in which an address is written, so the target itself is asked as well.
  const isThere = (row: Row): boolean => {
    if (places.includes(String(row['target_key']))) return true;
    const to = sendTargetOf(JSON.parse(String(row['target'])) as JsonObject);
    return to?.channel === 'mail' && placesUnder(key, to).some((k) => places.includes(k));
  };
  const sent = rows.flatMap((row): Copy[] => {
    const [sameTarget, sameIntent] = [isThere(row), row['intent_id'] === s.intentId];
    if (!sameTarget && !sameIntent) return [];
    const isSameText = saysSame(s, row['text_digest'], row['bare']);
    // All posts of an account go to one place, and one order can be for several. One that says something else is no copy.
    if (!isSameText && s.send?.channel === 'x') return [];
    const same = sameIntent || isSameText;
    const rule = ruleOf(sameTarget, same, row['done'] === 1);
    return rule === null
      ? []
      : [{ id: String(row['id']), state: String(row['state']), at: Number(row['at']), rule }];
  });
  const older = fromOlderData(r, s, { places, named: sent.map((c) => c.id) });
  return withinOneYes([...sent, ...older, ...inOtherWords(r, s)]);
}

/** On X the same order in other words counts even while another bot is sending it. */
function inOtherWords(r: Reader, { send, intentId, textDigest, writtenAt, actionId }: SendId): Copy[] {
  if (send?.channel !== 'x' || writtenAt === undefined) return [];
  if (send.replyTo !== undefined || send.edits !== undefined || send.byHand !== undefined) return [];
  return xCopies(r, intentId, actionId, writtenAt, textDigest);
}

/** A browser action has no send target. Its one approval still names any earlier X press or send. */
export function pressCopies(r: Reader, intentId: string | undefined, actionId?: string): Copy[] {
  return withinOneYes(xCopies(r, intentId ?? '', actionId ?? null));
}

function xCopies(
  r: Reader,
  intentId: string,
  actionId: string | null,
  writtenAt?: number,
  textDigest?: string,
): Copy[] {
  const copies = new Map<string, Copy>();
  // One press, one earlier copy, even for a thread.
  for (const h of forOrder(r, intentId, writtenAt)) {
    const id = pressOf(h.ref);
    if (id === actionId || h.textDigest === textDigest) continue;
    const state = h.state === 'claimed' ? 'dispatched' : h.state === 'ended' ? 'confirmed' : 'unconfirmed';
    if (!copies.has(id) || h.state !== 'ended')
      copies.set(id, { id, state, at: h.at, rule: h.state === 'ended' ? 'dup.recent' : 'dup.unresolved' });
  }
  return [...copies.values()];
}

/** The reader can judge a further post only after distinct, confirmed posts of this same work.
 * Never let that reading answer another duplicate on the card, a live claim or a retry of the same text. */
export function previousPosts({ t, a, run, send, keys }: Case, earlier: readonly string[]): string[] {
  if (earlier.length === 0 || a.intentId === undefined) return [];
  const texts =
    a.xPosts ??
    (send?.channel === 'x' &&
    send.edits === undefined &&
    send.replyTo === undefined &&
    send.byHand === undefined &&
    keys !== null
      ? [keys.textDigest]
      : []);
  if (texts.length === 0 || texts.includes(UNKNOWN_TEXT)) return [];
  const posts = forOrder(t, a.intentId, a.writtenAt);
  const ids = new Set<string>();
  for (const h of posts) {
    if (
      h.state !== 'ended' ||
      h.from === 'handoff' ||
      h.textDigest === UNKNOWN_TEXT ||
      texts.includes(h.textDigest)
    )
      return [];
    ids.add(pressOf(h.ref));
  }
  // The approval names one press. The order counts every post of a thread sent by that press.
  const named = new Set(earlier.map(pressOf));
  if (ids.size !== named.size || ![...named].every((id) => ids.has(id))) return [];
  const row = t
    .prepare(
      `SELECT count(*) AS n FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE a.id IN (SELECT value FROM json_each(?)) AND a.state = 'confirmed' AND r.root_id = ?`,
    )
    .get([JSON.stringify([...ids]), run.rootId]);
  return row?.['n'] === ids.size ? posts.map((h) => h.ref).sort() : [];
}

const saysSame = (s: SendId, ...digests: unknown[]): boolean =>
  digests.some((d) => d !== null && (d === s.textDigest || d === s.bare));

/** All of them, however many: what is more than one yes can name stands behind one name, which changes with any of them. */
function withinOneYes(all: Copy[]): Copy[] {
  if (all.length <= MOST_NAMED) return all;
  const sorted = all.toSorted((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  const [named, rest] = [sorted.slice(0, MOST_NAMED - 1), sorted.slice(MOST_NAMED - 1)];
  const ids = createHash('sha256').update(JSON.stringify(rest.map((c) => c.id).sort()));
  const states = new Set(rest.map((c) => c.state));
  return [
    ...named.toReversed(),
    {
      ...{ id: `many:${ids.digest('hex')}`, count: rest.length, at: rest[0]?.at ?? 0 },
      state: states.size === 1 ? (rest[0]?.state ?? '') : 'unknown',
      rule: STRICTEST.find((rule) => rest.some((c) => c.rule === rule)) ?? 'dup.unresolved',
    },
  ];
}
const STRICTEST = [
  'dup.unresolved',
  'dup.other_text',
  'dup.recent',
  'dup.other_target',
] as const satisfies DuplicateRule[];

/**
 * One of the messages that a draft was at a restore: `Was` of the voices, with the draft that keeps it. Most drafts keep none,
 * and are passed over without being read.
 */
const OF_DRAFTS = `SELECT d.id, d.intent_id, d.action_id, w.key AS n, w.value ->> 'text' AS text, w.value ->> 'bare' AS bare,
    w.value ->> 'at' AS at, w.value ->> 'to' AS name, w.value ->> 'places' AS places
  FROM (SELECT * FROM drafts WHERE instr(context, '"was":') > 0) d, json_each(d.context, '$.was') w`;
/** The first has the id of its draft. A draft that was another message at each of several restores is that many copies. */
const copyId = (row: Row): string =>
  row['n'] === 0 ? String(row['id']) : `${String(row['id'])}:${String(row['n'])}`;

/**
 * What a restore or a way back has brought back as a draft: the owner can have sent it since that copy was made, and in the
 * copy nothing had its yes. So the same message asks again before it goes, whatever became of the draft. Where an action
 * or a report that is `named` already says the same, that is the copy of this draft. Once
 * that one is named no more, as a day after it has gone, this is again: what went today says nothing of what went then.
 */
function fromOlderData(
  r: Reader,
  s: SendId,
  { places, named }: { places: readonly string[]; named: readonly string[] },
): Copy[] {
  const isNamed = r.prepare(
    `SELECT 1 FROM actions WHERE id IN (SELECT value FROM json_each(:named)) AND text_digest = :text
       AND target_key IN (SELECT value FROM json_each(:places))
       AND ((intent_id = :intent AND ${MAY_HAVE_GONE}) OR id = :own)
     UNION ALL
     SELECT 1 FROM handoffs WHERE id IN (SELECT value FROM json_each(:named)) AND state = 'reported'
       AND draft_id = :draft AND text_digest = :text AND target_key IN (SELECT value FROM json_each(:places))`,
  );
  return r
    .prepare(
      `${OF_DRAFTS} WHERE d.intent_id = ?1 OR w.value ->> 'text' = ?2
         OR w.value ->> 'bare' IN (SELECT value FROM json_each(?3)) ORDER BY at, d.id, n`,
    )
    .all([s.intentId, s.textDigest, JSON.stringify([s.textDigest, s.bare])])
    .flatMap((row): Copy[] => {
      const its = JSON.parse(String(row['places'])) as string[];
      const isThere = its.some((k) => places.includes(k));
      if (!isThere && row['intent_id'] !== s.intentId) return [];
      if (s.send?.channel === 'x' && !saysSame(s, row['text'], row['bare'])) return [];
      const [text, intent, own] = [row['text'] ?? '', row['intent_id'] ?? '', row['action_id'] ?? ''];
      const of = { named: JSON.stringify(named), places: JSON.stringify(its) };
      const draft = s.send?.channel === 'x' ? String(row['id']) : null;
      if (isNamed.get({ ...of, text, intent, own, draft }) !== undefined) return [];
      const rule = isThere ? 'dup.unresolved' : 'dup.other_target';
      return [{ id: copyId(row), state: 'expired', at: Number(row['at']), rule }];
    });
}
/** One of these by its name, for the card: where it would have gone then, and when it was written. */
export function olderCopy(r: Reader, id: string): EarlierCopy | null {
  const row = r
    .prepare(`${OF_DRAFTS} WHERE d.id = ? ORDER BY n`)
    .all([id.split(':')[0] ?? ''])
    .find((x) => copyId(x) === id);
  if (row === undefined) return null;
  const { name } = row;
  return {
    ...{ id, state: 'expired', at: Number(row['at']) },
    ...(typeof name === 'string' ? { to: name } : {}),
  };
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
  s: Pick<SendId, 'textDigest' | 'actionId'>,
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
