import { createHmac, randomUUID } from 'node:crypto';
import type { XTarget } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { isOrdered } from '../../engine/registry.ts';
import type { Action } from '../../engine/types.ts';
import { type Reader, meta } from '../../engine/rows.ts';
import { keysUnder } from '../../engine/send-keys.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Row, Store, Tx } from '../../store/index.ts';

// One row for each post that may go out on X, whichever way it goes (`x_holds`). The interface, the browser and the hand-off
// all come through `claim`, which looks and writes in one transaction before anything leaves.

export type From = 'action' | 'handoff' | 'browser';
// The editor could not be read, or a picture stands alone in it. That may be any post of its own order, and no other one.
export const UNKNOWN_TEXT = 'unknown';
export type BrowserContent = 'text' | 'link' | 'media' | 'media_link';
/** What makes two posts the same one: what they say, or what they answer or correct. One order can be for several. */
export interface Like {
  browserContent?: BrowserContent;
  pollDigest?: string;
  /** Only the owner can send a separately drafted post or name a copy that may have gone. */
  writtenAt?: number;
  despite?: readonly string[];
  afterPosts?: readonly string[];
  intentId: string;
  textDigest: string;
  answers?: string | undefined;
  versions?: readonly string[];
  edits?: string | undefined;
}
/** Which post it is: the action, the hand-off or the press that it belongs to. */
export interface Ref {
  from: From;
  ref: string;
}
export interface Hold extends Ref {
  id: string;
  account: string | null;
  state: 'claimed' | 'unresolved' | 'ended';
  ended?: 'posted' | 'refused' | 'there' | 'not_there';
  at: number;
  textDigest: string;
  textOnly: boolean;
  pollDigest: string | null;
  answers?: string;
  postId?: string;
}
const maybe = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
function holdOf(r: Row): Hold {
  const [ended, answers, postId] = [maybe(r['ended']), maybe(r['answers']), maybe(r['post_id'])];
  return {
    ...{ id: String(r['id']), from: String(r['from']) as From, ref: String(r['ref']) },
    ...{ account: maybe(r['account_id']) ?? null, state: String(r['state']) as Hold['state'] },
    pollDigest: maybe(r['poll_digest']) ?? null,
    textOnly: r['browser_content'] === 'text' && r['poll_digest'] === null,
    ...{ at: Number(r['opened_at']), textDigest: String(r['text_digest']) },
    ...(ended === undefined ? {} : { ended: ended as NonNullable<Hold['ended']> }),
    ...(answers === undefined ? {} : { answers }),
    ...(postId === undefined ? {} : { postId }),
  };
}

/** The digest by which two posts that a reader takes for the same are found, wherever the text comes from. */
export const digestOfPost = (r: Reader, text: string): string =>
  keysUnder(meta(r, 'digest_key') ?? '', { channel: 'x', account: '', attachments: [] }, text).textDigest;
// Unlike a caption, each choice has to match exactly, including its case and its place in the list.
export const digestOfPoll = (r: Reader, choices: readonly string[]): string =>
  createHmac('sha256', meta(r, 'digest_key') ?? '')
    .update(JSON.stringify(['x-poll', ...choices]))
    .digest('hex');
export const likeOf = (t: XTarget, intentId: string, textDigest: string): Like => ({
  ...{ intentId, textDigest, answers: t.replyTo?.postId, edits: t.edits },
});

const WHO: Readonly<Record<From, string>> = {
  action: 'was sent from here',
  handoff: 'was opened at X for you to post',
  browser: 'was posted on X’s website from here',
};
/** Nothing of the owner's reaches past it but their word on what became of the other one. */
function alike(h: Hold, isOnItsWay: boolean): never {
  throw new XinuError(
    'duplicate_unresolved',
    isOnItsWay
      ? `one like this ${WHO[h.from]} just now, and X has not answered yet`
      : `one like this ${WHO[h.from]}, and nobody knows whether it stands there. Look at X, and say on its card whether it is there`,
    { hold: { from: h.from, ref: h.ref, at: h.at } },
  );
}

/** One press in the browser can send a whole thread. The first post has the id of the press, and each other one its own. */
export const partOf = (press: string, n: number): string => (n === 0 ? press : `${press}:post:${n}`);
export const pressOf = (ref: string): string => ref.split(':post:', 1)[0] ?? ref;

/** A post that is about to go: for which order, what it says, and since when it says that. */
export interface OtherWords {
  intentId: string;
  /** In a browser the approval can precede the lookup. */
  despite?: readonly string[];
  /** The digests of its text. Of a thread each post has its own. */
  texts: readonly string[];
  writtenAt: number;
}

/** An order follows the owner across accounts, workers and restarts. Only a definite no frees it.
 * Separate drafts the owner already had before the send can go independently. A live claim always counts. */
export function forOrder(r: Reader, intentId: string, writtenAt?: number): Hold[] {
  if (intentId === '') return [];
  return r
    .prepare(
      `SELECT * FROM x_holds WHERE answers IS NULL AND edits IS NULL
         AND (intent_id = :intent OR (intent_id >= :series AND intent_id < :past))
         AND (state <> 'ended' OR ended IN ('posted', 'there'))
         AND (state = 'claimed' OR :written IS NULL OR opened_at <= :written)
       ORDER BY opened_at, rowid`,
    )
    .all({
      intent: intentId,
      // ':' and ';' are adjacent. This range includes every :post: suffix and uses the intent index.
      series: `${intentId}:post:`,
      past: `${intentId}:post;`,
      written: writtenAt ?? null,
    })
    .map(holdOf);
}

// Dispatch verified this action. A further post can pass only the receipts the reader saw,
// or the copies named on the approval. Neither permission applies to a new claim.
export function permissionFor(r: Reader, a: Action): Pick<Like, 'despite' | 'afterPosts' | 'writtenAt'> {
  if (isOrdered(a) && a.facts.own?.isSet === true && a.facts.own.afterPosts !== undefined)
    return { afterPosts: a.facts.own.afterPosts };
  if (a.authorisedBy?.startsWith('approval:') !== true) return {};
  const row = r
    .prepare('SELECT body FROM approvals WHERE id = ? AND action_id = ?')
    .get([a.authorisedBy.slice('approval:'.length), a.id]);
  if (typeof row?.['body'] !== 'string') return {};
  const body = parseSignedBody(row['body'], ['approval', 'approval_series']);
  return {
    despite: body.despite ?? [],
    ...(a.facts.writtenAt === undefined ? {} : { writtenAt: a.facts.writtenAt }),
  };
}

// Compare the full decimal ids as text. Neither JS numbers nor SQLite integers cover every X id.
const idKey = (id: string): string => id.padStart(20, '0');

// 0188 could assign two versions the same revision. An earlier recovery could also leave a
// whole chain ahead of its original. Check only the group of the draft or receipt (at most six ids).
const MISORDERED = `EXISTS (
  SELECT 1 FROM x_post_versions a JOIN x_post_versions b
    ON b.original_id = a.original_id AND b.revision >= a.revision
  WHERE a.original_id = p.original_id AND a.post_id <> b.post_id
    AND (a.revision = b.revision OR
         substr('00000000000000000000' || a.post_id, -20) > substr('00000000000000000000' || b.post_id, -20))
)`;

/** Shared versions anchor the order. Between anchors either history may omit edits.
 * Break ties between those separate runs by X id, without rounding a 20-digit id. */
function mergeVersions(ids: string[], known: string[]): string[] {
  const joined = [...ids];
  const anchors = new Set(known);
  let at = 0;
  for (const version of known) {
    const shared = joined.indexOf(version);
    if (shared >= 0) {
      at = shared + 1;
      continue;
    }
    while (at < joined.length) {
      const other = joined[at];
      if (other === undefined || anchors.has(other)) break;
      if (idKey(other) > idKey(version)) break;
      at++;
    }
    joined.splice(at++, 0, version);
  }
  return joined;
}

export class Claims {
  readonly #clock: Clock;
  #recovered = false;
  /** What this very process has claimed. Any other claim that still stands was cut off with the one before it. */
  readonly #own = new Set<string>();
  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Every read can reveal an edit, even when no draft or claim exists yet. X ids are global. */
  remember(t: Tx, histories: readonly string[][]): void {
    const put = t.prepare(
      `INSERT INTO x_post_versions (post_id, original_id, revision, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(post_id) DO UPDATE SET original_id = excluded.original_id, revision = excluded.revision
       WHERE original_id <> excluded.original_id OR revision <> excluded.revision`,
    );
    const now = this.#clock.now();
    for (const history of histories) {
      const ids = this.#joined(t, history);
      const first = ids[0];
      if (first === undefined) continue;
      for (const [revision, id] of ids.entries()) put.run([id, first, revision, now]);
    }
  }

  /** A read or a retained draft can overlap several parts of the index. */
  #joined(r: Reader, ids: string[], recovering?: Map<string, string[]>): string[] {
    let joined = [...new Set(ids)];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      const known = this.#stored(r, id, recovering);
      for (const version of known) seen.add(version);
      joined = mergeVersions(joined, known);
    }
    return joined;
  }

  /** Oldest first. A shorter history read later cannot hide a newer id. */
  versionsOf(r: Reader, id: string): string[] {
    // The browser and a phone can reach us before this module's first turn at startup.
    if (!this.#recovered) {
      const history = this.#missing(r).get(id);
      if (history !== undefined) return history;
    }
    return this.#stored(r, id);
  }
  #stored(r: Reader, id: string, recovering?: Map<string, string[]>): string[] {
    const joined = recovering?.get(id);
    if (joined !== undefined) return joined;
    const rows = r
      .prepare(
        `SELECT post_id FROM x_post_versions
         WHERE original_id = (SELECT original_id FROM x_post_versions WHERE post_id = ?) ORDER BY revision`,
      )
      .all([id]);
    if (rows.length === 0) return [id];
    const ids = rows.map((row) => String(row['post_id']));
    // Rebuild the old index before applying draft anchors and consecutive receipts.
    if (recovering !== undefined) ids.sort((a, b) => idKey(a).localeCompare(idKey(b)));
    return ids;
  }

  /** A receipt names consecutive versions. Anything indexed before the correction must also
   * precede the post it replaced, even if that post is missing from the index. */
  #joinCorrection(r: Reader, before: string, after: string, recovering?: Map<string, string[]>): string[] {
    const earlier = this.#stored(r, before, recovering);
    if (earlier.includes(after)) return earlier;
    const later = this.#stored(r, after, recovering);
    const left = earlier.indexOf(before);
    const right = later.indexOf(after);
    return [
      ...mergeVersions(earlier.slice(0, left), later.slice(0, right)),
      before,
      after,
      ...mergeVersions(earlier.slice(left + 1), later.slice(right + 1)),
    ];
  }

  /** Moving one correction can separate it from an already indexed successor. Keep each chain
   * at its first post, in the order of the receipts, leaving unrelated edits in place. */
  #ordered(r: Reader, ids: string[], live?: { before: string; after: string }): string[] {
    // Otherwise SQLite can visit every action hold for each split history.
    const rows = r
      .prepare(
        `SELECT edits, post_id FROM x_holds INDEXED BY x_holds_by_post
         WHERE "from" = 'action' AND ended = 'posted' AND edits IS NOT NULL AND post_id IS NOT NULL
           AND post_id IN (SELECT value FROM json_each(?))`,
      )
      .all([JSON.stringify(ids)]);
    const next = new Map<string, string>();
    for (const row of rows) next.set(String(row['edits']), String(row['post_id']));
    // The send ends its hold in this transaction, just after recording the correction.
    if (live !== undefined) next.set(live.before, live.after);
    const successors = new Set(next.values());
    const remaining = new Set(ids);
    const ordered: string[] = [];
    for (const first of ids) {
      if (successors.has(first)) continue;
      let id: string | undefined = first;
      while (id !== undefined && remaining.delete(id)) {
        ordered.push(id);
        id = next.get(id);
      }
    }
    // Even inconsistent receipts must never hide an id with a hold.
    return remaining.size === 0 ? ordered : ids;
  }
  corrected(t: Tx, before: string, after: string): void {
    const ids = this.#joinCorrection(t, before, after);
    this.remember(t, [this.#ordered(t, ids, { before, after })]);
  }

  /** Old indexes could split a question even when the correction itself was already indexed. */
  #missing(r: Reader): Map<string, string[]> {
    const histories = new Map<string, string[]>();
    const drafts = r
      .prepare(
        `SELECT DISTINCT context -> '$.shown.versions' AS ids FROM drafts
         WHERE channel = 'x' AND json_type(context, '$.shown.versions') = 'array'
           AND json_array_length(context, '$.shown.versions') BETWEEN 2 AND 6
           AND EXISTS (
             SELECT 1 FROM json_each(context, '$.shown.versions') v
             LEFT JOIN x_post_versions p ON p.post_id = v.value
             WHERE p.original_id IS NULL OR p.original_id IS NOT (
               SELECT original_id FROM x_post_versions WHERE post_id = context ->> '$.shown.versions[0]'
             ) OR (v.key = 0 AND ${MISORDERED})
           )`,
      )
      .all([]);
    // Older sends kept the two ids only on the completed hold. Some indexes put the receipt at the end.
    const rows = r
      .prepare(
        `SELECT edits, post_id FROM x_holds h
         WHERE "from" = 'action' AND ended = 'posted' AND edits IS NOT NULL AND post_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM x_post_versions v JOIN x_post_versions p ON p.original_id = v.original_id
             WHERE v.post_id = h.post_id AND p.post_id = h.edits AND v.revision = p.revision + 1
               AND NOT ${MISORDERED}
           )
         ORDER BY h.rowid`,
      )
      .all([]);
    for (const row of rows) {
      const ids = this.#joinCorrection(r, String(row['edits']), String(row['post_id']), histories);
      for (const id of ids) histories.set(id, ids);
    }
    // Place consecutive pairs first so a partial draft cannot move an indexed prefix inside a pair.
    for (const row of drafts) {
      const versions = JSON.parse(String(row['ids'])) as unknown[];
      if (!versions.every((v): v is string => typeof v === 'string' && /^[0-9]{1,20}$/.test(v))) continue;
      const ids = this.#joined(r, versions, histories);
      for (const id of ids) histories.set(id, ids);
    }
    // Only revisit receipts for the histories that changed, including pairs adjacent in the old index.
    for (const ids of new Set(histories.values())) {
      const ordered = this.#ordered(r, ids);
      for (const id of ids) histories.set(id, ordered);
    }
    return histories;
  }
  recover(store: Store): void {
    store.tx((t) => {
      const histories = new Set(this.#missing(t).values());
      if (histories.size > 0) this.remember(t, [...histories]);
      this.cutOff(t);
    });
    this.#recovered = true;
  }

  of(r: Reader, { from, ref }: Ref): Hold | null {
    const row = r.prepare('SELECT * FROM x_holds WHERE "from" = ? AND ref = ?').get([from, ref]);
    return row === undefined ? null : holdOf(row);
  }
  /** All that one press has claimed. */
  ofPress(r: Reader, press: string): Hold[] {
    return r
      .prepare(
        `SELECT * FROM x_holds WHERE "from" = 'browser' AND (ref = :press OR substr(ref, 1, length(:more)) = :more)
         ORDER BY rowid`,
      )
      .all({ press, more: `${press}:post:` })
      .map(holdOf);
  }
  /** Throws while one like it is on its way or may stand there, on whatever account and by whatever way. */
  mustBeFree(r: Reader, like: Like, self: Ref | null): void {
    // The same press is checked twice. Its claimed positions may repeat one another.
    const press = self?.from === 'browser' ? pressOf(self.ref) : null;
    const versions = like.answers === undefined ? [] : this.versionsOf(r, like.answers);
    const row = r
      .prepare(
        `SELECT * FROM x_holds WHERE state <> 'ended' AND NOT ("from" = :from AND ref = :ref)
           AND NOT ("from" = 'browser' AND state = 'claimed' AND :press IS NOT NULL
             AND (ref = :press OR substr(ref, 1, length(:more)) = :more))
           AND (edits = :edits OR answers IN (SELECT value FROM json_each(:answers))
                OR CASE WHEN :unknown IN (text_digest, :text) THEN intent_id = :intent ELSE text_digest = :text END)
         ORDER BY state = 'unresolved' DESC, opened_at LIMIT 1`,
      )
      .get({
        ...{ from: self?.from ?? '', ref: self?.ref ?? '', intent: like.intentId, text: like.textDigest },
        press,
        more: `${press ?? ''}:post:`,
        unknown: UNKNOWN_TEXT,
        answers: JSON.stringify([...versions, ...(like.versions ?? [])]),
        edits: like.edits ?? null,
      });
    if (row === undefined) return;
    const hold = holdOf(row);
    alike(hold, hold.state === 'claimed' && this.#own.has(hold.id));
  }
  /** The last check is in the transaction that writes the claim, after any lookups or approvals. */
  #mustBeFirst(r: Reader, self: Ref, like: Like): void {
    if (like.answers !== undefined || like.edits !== undefined) return;
    for (const h of forOrder(r, like.intentId)) {
      if (
        h.from === self.from &&
        (h.ref === self.ref || (self.from === 'browser' && pressOf(h.ref) === pressOf(self.ref)))
      )
        continue;
      if (h.state !== 'claimed' && h.textDigest !== like.textDigest) {
        if (like.writtenAt !== undefined && like.writtenAt < h.at) continue;
        // Hand-offs compare the complete list in this transaction before returning the address.
        if (self.from === 'handoff' || like.despite?.includes(pressOf(h.ref))) continue;
        if (h.state === 'ended' && like.afterPosts?.includes(h.ref)) continue;
      }
      if (h.state === 'ended')
        throw new XinuError(
          'duplicate_unresolved',
          'This post is already on X. Check the earlier post on its card.',
        );
      alike(h, h.state === 'claimed' && this.#own.has(h.id));
    }
  }
  /** Whether a program has answered this post already. X lets it do that once. */
  hasAnswered(r: Reader, postId: string): boolean {
    const row = r
      .prepare(
        `SELECT 1 AS n FROM x_holds WHERE answers IN (SELECT value FROM json_each(?))
         AND "from" = 'action' AND ended IN ('posted', 'there') LIMIT 1`,
      )
      .get([JSON.stringify(this.versionsOf(r, postId))]);
    return row !== undefined;
  }
  /** What X calls the post that came of an action. */
  postOf(r: Reader, actionId: string): string | null {
    return this.of(r, { from: 'action', ref: actionId })?.postId ?? null;
  }
  /**
   * The action of ours that made this post, and since when it stands. A correction gives it another id and makes no new one.
   * Null: it did not go out from here, or nobody knows what X calls it.
   */
  madeHere(
    r: Reader,
    account: string,
    postId: string,
  ): { actionId: string; at: number; isTakenBack: boolean } | null {
    const by = r.prepare(
      `SELECT * FROM x_holds WHERE post_id = ? AND account_id = ? AND "from" = 'action' AND ended = 'posted'`,
    );
    const last = by.get([postId, account]);
    let first = last;
    // X takes five corrections of one post.
    for (let n = 0; n < 10 && typeof first?.['edits'] === 'string'; n += 1)
      first = by.get([first['edits'], account]);
    if (last === undefined || first === undefined || typeof first['edits'] === 'string') return null;
    return {
      ...{ actionId: String(last['ref']), at: Number(first['ended_at']) },
      isTakenBack: last['taken_back_at'] !== null,
    };
  }
  takenBack(t: Tx, account: string, postId: string, now: number): void {
    t.prepare('UPDATE x_holds SET taken_back_at = ? WHERE post_id = ? AND account_id = ?').run([
      ...[now, postId, account],
    ]);
  }
  /** Whether a post of this id came from here. */
  isOurs(r: Reader, account: string, postId: string): boolean {
    const row = r
      .prepare('SELECT 1 AS n FROM x_holds WHERE post_id = ? AND account_id = ? LIMIT 1')
      .get([postId, account]);
    return row !== undefined;
  }

  /**
   * The one claim before anything leaves: the request, the press, the address. The same one asks again after its sign-in was
   * renewed, and nothing else ever finds its own claim still standing.
   */
  claim(t: Tx, self: Ref, account: string | null, like: Like): void {
    this.mustBeFree(t, like, self);
    this.#mustBeFirst(t, self, like);
    const own = this.of(t, self);
    if (own?.state === 'claimed') {
      if (
        self.from === 'browser' &&
        (own.textDigest !== like.textDigest ||
          own.pollDigest !== (like.pollDigest ?? null) ||
          own.textOnly !== (like.browserContent === 'text' && like.pollDigest === undefined))
      )
        throw new XinuError('conflict', 'the post changed before it was sent');
      return;
    }
    if (own !== null)
      throw new XinuError('conflict', 'this one has been tried already', { state: own.state });
    const [id, now] = [randomUUID(), this.#clock.now()];
    this.#own.add(id);
    t.prepare(
      `INSERT INTO x_holds (id, account_id, "from", ref, intent_id, text_digest, answers, edits, state, opened_at, created_at, browser_content, poll_digest)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'claimed', ?, ?, ?, ?)`,
    ).run([
      ...[id, account, self.from, self.ref, like.intentId, like.textDigest],
      ...[
        like.answers ?? null,
        like.edits ?? null,
        now,
        now,
        like.browserContent ?? null,
        like.pollDigest ?? null,
      ],
    ]);
  }
  /** The owner has said of something that nobody here has sent that it stands there. */
  stood(t: Tx, self: Ref, account: string, like: Like): void {
    const now = this.#clock.now();
    t.prepare(
      `INSERT INTO x_holds (id, account_id, "from", ref, intent_id, text_digest, answers, edits, state, opened_at, ended,
         ended_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ended', ?, 'there', ?, ?)`,
    ).run([
      ...[randomUUID(), account, self.from, self.ref, like.intentId, like.textDigest],
      ...[like.answers ?? null, like.edits ?? null, now, now, now],
    ]);
  }
  /** What became of it is known. Says whether there was one that had not ended. */
  end(t: Tx, { from, ref }: Ref, how: NonNullable<Hold['ended']>, postId?: string): boolean {
    const { changes } = t
      .prepare(
        `UPDATE x_holds SET state = 'ended', ended = ?, ended_at = ?, post_id = ?
         WHERE "from" = ? AND ref = ? AND state <> 'ended'`,
      )
      .run([how, this.#clock.now(), postId ?? null, from, ref]);
    return changes === 1;
  }
  /** Nobody knows whether it stands there. From now on only the owner says it, or X itself by its id. */
  doubt(t: Tx, { from, ref }: Ref): void {
    t.prepare(
      `UPDATE x_holds SET state = 'unresolved' WHERE "from" = ? AND ref = ? AND state = 'claimed'`,
    ).run([from, ref]);
  }
  /** At a start: whatever was on its way when it all stopped can stand there. What went out since is not cut off. */
  cutOff(t: Tx): void {
    t.prepare(
      `UPDATE x_holds SET state = 'unresolved'
       WHERE state = 'claimed' AND id NOT IN (SELECT value FROM json_each(?))`,
    ).run([JSON.stringify([...this.#own])]);
  }
}
