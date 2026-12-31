import type { JsonObject, SendTarget, XAnswered, XTarget } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { readLabels } from '../../tools/account-answers.ts';
import type { TargetBuilder, ThreadSource, Waiting } from '../../voices/ports.ts';
import type { Account as Named, Attachment, Excerpt, ThreadRef } from '../../voices/types.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { XPost } from './api.ts';
import type { Claims } from './claims.ts';
import { X, type XConnector, type XWho, hasNamed, whoOf, xRow } from './index.ts';
import type { Payer } from './meter.ts';
import { FOR_CARD_MS, type Seen, type SeenPosts, isMine, newestOf, noCorrection } from './seen.ts';

export interface DraftingParts {
  clock: Clock;
  store: () => Store;
  x: XConnector;
  seen: SeenPosts;
  claims: Claims;
  mask: MaskSecrets;
}
/** `as` of a ref: an answer goes under the post, a correction takes its place. */
export const CORRECTION = 'correction';
/** A hand-off can outlive the lookup cache. Keep the ids with the masked question, off the card. */
export const questionShown = (answer: XAnswered, versions: string[]): JsonObject => ({
  answers: { ...answer },
  ...(versions.length > 1 ? { versions } : {}),
});
export const refOf = (account: string, postId: string, as?: typeof CORRECTION): JsonObject => ({
  ...{ channel: X, account, postId },
  ...(as === undefined ? {} : { as }),
});
/** Who wrote it and whom X lists as named in it, but for the owner: without the "@", as a target names them. */
const takingPart = ({ author, authorId, named }: XPost, me: XWho): string[] => {
  const all = [...(author === undefined ? [] : [{ id: authorId, handle: author }]), ...named];
  return [...new Set(all.filter((p) => p.id !== me.id).map((p) => p.handle))];
};
const isCorrection = (ref: ThreadRef): boolean => ref['as'] === CORRECTION;

/** What a draft is about on X, and where it goes. */
export class XDrafting implements ThreadSource, TargetBuilder {
  readonly channel = X;
  readonly #p: DraftingParts;
  constructor(p: DraftingParts) {
    this.#p = p;
  }

  /** The post, and whether a program may answer it. Read at most once in five minutes, for X takes money each time. */
  async look(account: string, postId: string, by: Payer, within?: number): Promise<Seen> {
    const known = this.#p.seen.get(account, postId, within);
    if (known !== null) return known;
    const { row, me } = this.#who(account);
    const g = { by, beside: true };
    const post = await this.#p.x.at(row, (c) => this.#p.x.api.current(c, postId, g));
    const called = isMine(post, me)
      ? 'mine'
      : hasNamed(post, me) || (await this.#quotesUs(account, post, me, by))
        ? 'called'
        : 'not_called';
    return this.#p.seen.put(account, postId, post, called);
  }
  /** Whether it quotes a post of the account. X names the quoted post and not whose it is. */
  async #quotesUs(account: string, { quotes }: XPost, me: XWho, by: Payer): Promise<boolean> {
    if (quotes === undefined) return false;
    if (this.#p.store().readTx((r) => this.#p.claims.isOurs(r, account, quotes))) return true;
    const { row } = this.#who(account);
    try {
      return isMine(await this.#p.x.one(row, quotes, {}, { by, beside: true }), me);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return false;
      throw e;
    }
  }
  /** An own post, for a correction of it. */
  async lookAtMine(account: string, postId: string, by: Payer): Promise<XPost> {
    const known = this.#p.seen.get(account, postId, FOR_CARD_MS);
    if (known?.called === 'mine') return known.post;
    const { row, me } = this.#who(account);
    const post = await this.#p.x.look(row, postId, { by, beside: true });
    if (!isMine(post, me)) throw new XinuError('unsupported', 'only a post of this account can be corrected');
    this.#p.seen.put(account, postId, post, 'mine');
    return post;
  }
  #who(account: string): { row: ReturnType<typeof xRow>; me: XWho } {
    const row = this.#p.store().readTx((r) => xRow(r, account));
    const me = whoOf(row);
    if (me === null) throw new XinuError('needs_sign_in', 'nobody has signed in to X there yet');
    return { row, me };
  }

  shown(post: XPost, me: XWho): XAnswered {
    const author = isMine(post, me) ? me.handle : (post.author ?? '');
    return { postId: post.id, author, text: this.#p.mask(post.text).text };
  }

  async excerpt(ref: ThreadRef, _: number, by?: Payer): Promise<Excerpt> {
    const { account, postId = '' } = ref;
    if (by === undefined) throw new XinuError('unsupported', 'a post is read for a piece of work only');
    const corrects = isCorrection(ref);
    const { post, called } = corrects
      ? { post: await this.lookAtMine(account, postId, by), called: 'mine' as const }
      : await this.look(account, postId, by, FOR_CARD_MS);
    const { row, me } = this.#who(account);
    if (corrects) {
      const no = noCorrection(post, this.#p.clock.now());
      if (no !== null) throw new XinuError('unsupported', no);
    }
    const own = called === 'mine';
    const shown = this.shown(post, me);
    const { text } = shown;
    const id = corrects ? `edit:${newestOf(post)}` : post.id;
    return {
      ...{ text, origin: 'untrusted', labels: readLabels(row.space, [account]) },
      conversation: `${corrects ? 'edit' : 'post'}:${post.versions[0] ?? post.id}`,
      newest: { id, own, at: post.at ?? this.#p.clock.now(), text },
      ...{ people: takingPart(post, me), newestIncomingId: own ? null : id },
      // One post is read, for X takes money for each. What else its author wrote under it is not known here.
      unanswered: own ? [] : [{ id, text }],
      shown: corrects
        ? { was: { ...shown } }
        : {
            ...questionShown(shown, post.versions),
            // The original lookup proved who wrote the quoted post. Never buy it again for a typed answer.
            ...(called === 'called' && !hasNamed(post, me) && post.quotes !== undefined
              ? { quotedOwn: post.quotes }
              : {}),
          },
    };
  }
  /** The owner's own posts are read when they ask for that, and not for every draft: X takes money for it. */
  ownLast(): Promise<string[]> {
    return Promise.resolve([]);
  }

  /**
   * A post of its own is written to nobody, so nobody waits for it. Of an answer, `excerpt` has read the post that it is
   * for. X is asked for no more: it takes money for each post.
   */
  waiting(): Promise<Waiting[]> {
    return Promise.resolve([]);
  }

  build(
    account: Named,
    _to: unknown,
    _subject?: string,
    thread?: ThreadRef,
    attachments: Attachment[] = [],
  ): Promise<SendTarget> {
    for (const { xPicture } of attachments as XTarget['attachments'])
      if (xPicture !== undefined && this.#p.mask(xPicture.description).all > 0)
        throw new XinuError('policy_blocked', 'remove private codes and links from the picture description');
    const plain = { channel: X, account: account.id, attachments } as const;
    if (thread === undefined) return Promise.resolve(plain);
    const id = thread['postId'] ?? '';
    const seen = this.#p.seen.get(account.id, id);
    const about = this.#p.store().readTx((r) => {
      if (seen === null) return this.#before(r, account.id, id);
      const { post } = seen;
      if (isCorrection(thread)) return { edits: newestOf(post) };
      const author = seen.called === 'mine' ? whoOf(xRow(r, account.id))?.handle : post.author;
      return { replyTo: { postId: newestOf(post), author: author ?? '' } };
    });
    return Promise.resolve({ ...plain, ...about });
  }
  /** As a draft about the same post had it, when that was read too long ago. */
  #before(r: Reader, account: string, postId: string): Pick<XTarget, 'edits' | 'replyTo'> {
    const row = r
      .prepare(
        `SELECT target FROM drafts WHERE account_id = ? AND context ->> '$.thread.postId' = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get([account, postId]);
    if (row === undefined) throw new XinuError('timeout', 'read this post again first');
    const { edits, replyTo } = JSON.parse(String(row['target'])) as Partial<XTarget>;
    return { ...(edits === undefined ? {} : { edits }), ...(replyTo === undefined ? {} : { replyTo }) };
  }
  /** Nobody is addressed on X. */
  fits(): boolean {
    return false;
  }
}
