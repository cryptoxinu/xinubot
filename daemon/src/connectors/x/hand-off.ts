import type { HandoffAnswer, JsonObject, SendTarget, XAnswered, XTarget } from '@xinu/proto';
import { type Reader, readAction } from '../../engine/rows.ts';
import type { ActionStates } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { HandedOver, HandoffWay } from '../../outbound/handoff.ts';
import { partsOf } from '../../outbound/series.ts';
import { sameJson } from '../../policy/case.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Drafts } from '../../voices/drafts.ts';
import type { Draft } from '../../voices/types.ts';
import type { xCardPart } from './card.ts';
import { type Claims, type Ref, digestOfPost, likeOf } from './claims.ts';
import { type XDrafting, questionShown } from './drafting.ts';
import { X, whoOf, xRow } from './index.ts';
import { mustBeLooked } from './looked.ts';
import { type SeenPosts, newestOf } from './seen.ts';

export interface HandoffParts {
  store: () => Store;
  claims: Claims;
  seen: SeenPosts;
  drafting: XDrafting;
  states: () => ActionStates;
  drafts: () => Drafts;
  card: ReturnType<typeof xCardPart>;
  /** Runs something once the transaction at hand is over. */
  later: (work: () => void) => void;
}

/** X's own pages that open filled in. The owner presses there, and nobody else. */
const PAGE = 'https://x.com/intent/';
function pageOf(t: XTarget, text: string): string {
  const { follow, like } = t.byHand ?? {};
  const [page, query] =
    follow !== undefined
      ? ['follow', { screen_name: follow }]
      : like !== undefined
        ? ['like', { tweet_id: like }]
        : ['post', { text, ...(t.replyTo === undefined ? {} : { in_reply_to: t.replyTo.postId }) }];
  const url = new URL(page, PAGE);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.href;
}
const xIn = (t: SendTarget): XTarget => {
  if (t.channel !== 'x') throw new XinuError('unsupported', 'this is no post on X');
  return t;
};
const refOf = (id: string): Ref => ({ from: 'handoff', ref: id });

/** What the owner sends themself on X's own page (R-108, R-130). It needs no sign-in here and asks X for nothing. */
export function xHandoff(p: HandoffParts): HandoffWay {
  /** All that the card says of it, but for how far it has come. */
  const said = (v: unknown): JsonObject => {
    const { posts = [], ...rest } = (v ?? {}) as { posts?: { text: string }[] } & JsonObject;
    return { ...rest, posts: posts.map((x) => x.text) };
  };
  const conflict = (d: Draft, why: string, answer?: XAnswered | string): never => {
    // Whatever is thrown takes back what was written, so the card is drawn anew right after.
    p.later(() =>
      p.store().tx((t) => {
        const drafts = p.drafts();
        let now = drafts.read(t, d.id);
        if (now.rev !== d.rev || (now.state !== 'open' && now.state !== 'prepared')) return;
        if (answer === undefined) return void drafts.save(t, now);
        if (now.actionId !== null) {
          if (readAction(t, now.actionId).state !== 'proposed') return;
          p.states().supersede(t, now.actionId, 'thread_moved');
          now = drafts.read(t, d.id);
        }
        const { postId, author } = typeof answer === 'string' ? { postId: answer, author: '' } : answer;
        const target = { ...(now.target as JsonObject), replyTo: { postId, author } };
        const thread = { channel: X, account: now.accountId, postId };
        const versions = p.claims.versionsOf(t, postId);
        const shown = typeof answer === 'string' ? { versions } : questionShown(answer, versions);
        drafts.save(t, {
          ...now,
          target,
          rev: now.rev + 1,
          newestMessageId: postId,
          context: { ...now.context, thread, shown },
        });
      }),
    );
    throw new XinuError('conflict', why);
  };
  const mustBePost = (target: XTarget, text: string): void => {
    if (target.edits !== undefined)
      throw new XinuError('unsupported', 'a correction by hand is made at X, on the post itself');
    if (target.attachments.length > 0)
      throw new XinuError(
        'unsupported',
        'X’s page takes no picture from here, so take it out or add it there',
      );
    if (partsOf(X, target, text).length > 1)
      throw new XinuError('unsupported', 'X’s page takes one post at a time, so make a draft of each');
  };
  const like = (h: HandedOver) => ({
    ...likeOf(xIn(h.target), h.d.intentId, h.textDigest),
    writtenAt: h.d.editedAt,
    versions: (h.d.context.shown?.['versions'] as string[] | undefined) ?? [],
  });
  return {
    channel: X,
    asShown(t, d, tap) {
      // Said first, for a card from before the restore does not say it yet.
      mustBeLooked(t, d.accountId);
      const text = p.drafts().textOf(t, d);
      const card = t.prepare("SELECT body -> 'x' AS x FROM cards WHERE id = ?").get([d.cardId])?.['x'];
      const now = p.card(t, d, text, p.drafts().labelsOf(t, d)).x;
      if (typeof card !== 'string' || !sameJson(said(JSON.parse(card)), said(now)))
        conflict(d, 'something about this has changed since you saw it, so read it once more');
      const target = xIn(d.target as unknown as SendTarget);
      const { account, replyTo } = target;
      if (replyTo === undefined) return;
      const latest = p.claims.versionsOf(t, replyTo.postId).at(-1) ?? replyTo.postId;
      const seen = p.seen.get(account, latest);
      const me = whoOf(xRow(t, account));
      const answer = seen === null || me === null ? undefined : p.drafting.shown(seen.post, me);
      if (answer === undefined || answer.postId !== latest) {
        // An expired lookup must not hide an existing hold behind a request for review.
        p.claims.mustBeFree(t, likeOf(target, d.intentId, digestOfPost(t, text)), null);
        if (replyTo.postId !== latest || now?.answers !== undefined)
          conflict(d, 'check the destination on the new card before opening X', latest);
        if (tap['reviewedPostId'] !== latest)
          throw new XinuError('conflict', 'confirm the destination on the card before opening X');
        return;
      }
      if (seen !== null && newestOf(seen.post) !== answer.postId)
        throw new XinuError('conflict', 'read the latest version of this post again first');
      if (!sameJson(now?.answers ?? null, answer))
        conflict(d, 'the post that this answers has changed, so read it once more', answer);
      if (
        now?.answers !== undefined &&
        (now.answers.postId !== replyTo.postId || now.answers.author !== replyTo.author)
      )
        conflict(d, 'check which post this answers before opening X', answer);
    },
    begin(t, h) {
      const target = xIn(h.target);
      xRow(t, target.account);
      mustBeLooked(t, target.account);
      // Who is followed and what is liked is no post, and doing it twice does nothing.
      if (target.byHand !== undefined) return;
      mustBePost(target, h.text);
      p.claims.claim(t, refOf(h.id), target.account, like(h));
    },
    stood(t, h) {
      const target = xIn(h.target);
      if (target.byHand === undefined) p.claims.stood(t, refOf(h.id), target.account, like(h));
    },
    words: (_: Reader, _d: Draft, target: SendTarget, text: string): Omit<HandoffAnswer, 'id'> => ({
      ...{ participants: [], text },
      url: pageOf(xIn(target), text),
    }),
    ended(t: Tx, id: string, how) {
      if (how === 'unknown') p.claims.doubt(t, refOf(id));
      else p.claims.end(t, refOf(id), how);
    },
  };
}
