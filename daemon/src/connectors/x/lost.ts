import { withDeadline } from '../../clock.ts';
import { putNotice } from '../../engine/health.ts';
import { type Reader, isBlanked, readAction, readRun } from '../../engine/rows.ts';
import type { ActionStates } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import type { XPost } from './api.ts';
import {
  type Claims,
  type Hold,
  type OtherWords,
  UNKNOWN_TEXT,
  digestOfPost,
  forOrder,
  pressOf,
} from './claims.ts';
import { type XConnector, whoOf, xRow } from './index.ts';
import { type Meter, type Payer, dollars } from './meter.ts';
import { hasLink } from './text.ts';
import { APART_MS, bornAt } from './own-post.ts';

// X took a post, and its answer was lost. Then the same order comes again in other words. Before those go out, the newest
// posts of the account are read: where the first one stands, it is settled and the second one does not go by itself.

/** Whoever waits for this gives a service ten seconds. */
const LOOK_MS = 8_000;
const NEWEST = 10;
/** X takes money for each post that it shows, so the same question is not asked again at once. */
const AGAIN_MS = 60_000;
const MOST_ASKED = 200;

export interface LostParts {
  clock: Clock;
  store: () => Store;
  claims: Claims;
  x: Pick<XConnector, 'mine'>;
  blobs: () => Pick<BlobStore, 'readNow'>;
  states: () => Pick<ActionStates, 'resolve'>;
  log: () => Logger;
  meter: Pick<Meter, 'most'>;
}

/** X writes three signs in another way in what it gives back. */
const plain = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
// X can shorten a link. Only a destination supplied for that exact link can restore the original text.
function expanded({ text, urls = [] }: XPost): string {
  const links = new Map(urls.map(({ short, expanded }) => [short, expanded]));
  return plain(text).replaceAll(/https?:\/\/t\.co\/[a-zA-Z0-9]+/g, (url) => links.get(url) || url);
}

interface Recent {
  at: number;
  posts: Promise<XPost[]>;
  timer: ReturnType<Clock['setTimer']>;
}

export class LostPosts {
  readonly #p: LostParts;
  /** All holds on the same account share a read, even while it is in flight. */
  readonly #recent = new Map<string, Recent>();
  constructor(p: LostParts) {
    this.#p = p;
  }

  stop(): void {
    for (const entry of this.#recent.values()) entry.timer.cancel();
    this.#recent.clear();
  }

  /**
   * A receipt settles the order for every later try. When nobody can tell, leave the earlier
   * copy on the owner's approval. A partial thread still needs evidence for its remaining positions.
   * `accounts`: where to look for one that went out through the browser.
   */
  async look(q: OtherWords, accounts: readonly string[], by: Payer): Promise<void> {
    const prior = this.#p.store().readTx((r) => forOrder(r, q.intentId, q.writtenAt));
    const lost = prior.filter(
      (h) =>
        h.state === 'unresolved' &&
        h.from !== 'handoff' &&
        h.textDigest !== UNKNOWN_TEXT &&
        !q.texts.includes(h.textDigest),
    );
    const { clock, store, log, meter, x } = this.#p;
    const found: { ref: string; url: string }[] = [];
    let total = 0;
    let checked = 0;
    for (const account of new Set(lost.flatMap((h) => (h.account === null ? accounts : [h.account])))) {
      const here = lost.filter((h) => (h.account ?? account) === account);
      try {
        const row = store().readTx((r) => xRow(r, account));
        const me = whoOf(row);
        if (me === null) continue;
        const key = `${row.space} ${me.id}`;
        const now = clock.now();
        let recent = this.#recent.get(key);
        if (recent === undefined || now - recent.at >= AGAIN_MS) {
          total += meter.most({ op: 'mine', limit: NEWEST, ownApp: me.ownApp });
          checked += 1;
          const posts = withDeadline(
            ...([clock, LOOK_MS, x.mine(row, NEWEST, { by, beside: true })] as const),
            () => new XinuError('timeout', 'X did not answer in time'),
          );
          recent?.timer.cancel();
          this.#recent.delete(key);
          const [oldest] = this.#recent.keys();
          if (this.#recent.size >= MOST_ASKED && oldest !== undefined) {
            this.#recent.get(oldest)?.timer.cancel();
            this.#recent.delete(oldest);
          }
          const timer = clock.setTimer(AGAIN_MS, () => {
            if (this.#recent.get(key)?.posts === posts) this.#recent.delete(key);
          });
          recent = { at: now, posts, timer };
          this.#recent.set(key, recent);
        }
        const { at, posts } = recent;
        const all = await posts;
        for (const hold of here) {
          if (hold.at > at) continue;
          const matches = store().readTx((r) =>
            all.filter((p) => p.authorId === me.id && this.#isIt(r, hold, p, all)),
          );
          const [post] = matches;
          if (matches.length !== 1 || post === undefined) continue;
          if (this.#settle(hold, post.id))
            found.push({ ref: pressOf(hold.ref), url: `https://x.com/${me.handle}/status/${post.id}` });
        }
      } catch (e) {
        log().error('x.look_for_lost', e, { account, holds: here.length });
      }
    }
    const url = found.find((one) => !q.despite?.includes(one.ref))?.url;
    if (url === undefined && found.length > 0) return;
    const cost =
      checked === 0
        ? ''
        : ` Checking ${checked} ${checked === 1 ? 'account' : 'accounts'} may cost up to ${dollars(total)} in total.`;
    if (url !== undefined)
      throw new XinuError(
        'duplicate_unresolved',
        `The first post of this order is on X already: ${url}.${cost}`,
        { stands: url },
      );
    if (checked > 0)
      store().tx((t) => {
        putNotice(t, {
          code: 'x_lookup',
          threadId: readRun(t, by.runId).threadId,
          text: `Xinu Bot could not confirm the earlier post on X. Check it before sending again.${cost}`,
        });
      });
  }
  /** A thread continues only under the preceding post on this very account. Feed order proves nothing. */
  #inThread(r: Reader, hold: Hold, post: XPost, all: readonly XPost[]): boolean {
    if (hold.from !== 'browser') return post.answers === undefined;
    const parts = this.#p.claims.ofPress(r, pressOf(hold.ref));
    const n = parts.findIndex((h) => h.id === hold.id);
    if (n === 0) {
      if (post.answers !== undefined) return false;
      const second = parts[1];
      return (
        second === undefined ||
        all.some((p) => p.authorId === post.authorId && p.answers === post.id && this.#matches(r, second, p))
      );
    }
    const previous = parts[n - 1]?.postId;
    return (
      previous !== undefined &&
      post.answers === previous &&
      all.some((p) => p.id === previous && p.authorId === post.authorId)
    );
  }
  #isIt(r: Reader, hold: Hold, post: XPost, all: readonly XPost[]): boolean {
    return this.#matches(r, hold, post) && this.#inThread(r, hold, post, all);
  }
  /** It says the same, it came there since, and no other post from here is known to be that one. */
  #matches(r: Reader, hold: Hold, post: XPost): boolean {
    if (post.repost === true) return false;
    if ((post.at ?? bornAt(post.id)) < hold.at - APART_MS) return false;
    if (r.prepare('SELECT 1 FROM x_holds WHERE post_id = ? LIMIT 1').get([post.id]) !== undefined)
      return false;
    // Upload ids are not kept with the claim. A caption alone cannot identify a picture.
    if (post.attached === true || post.quotes !== undefined) return false;
    const said = expanded(post);
    // A browser digest folds case, but a URL path can be case sensitive.
    if (hold.from === 'browser')
      return hold.textOnly && !hasLink(said) && digestOfPost(r, said) === hold.textDigest;
    const action = readAction(r, hold.ref);
    if (isBlanked(action)) return false;
    const { attachments } = action.target as { attachments?: unknown };
    if (!Array.isArray(attachments) || attachments.length !== 0) return false;
    const bytes = this.#p.blobs().readNow(action.payloadBlob);
    return bytes !== null && new TextDecoder().decode(bytes).trim() === said.trim();
  }
  /** The claim and its action together, so that its card says that it stands. Of a thread every post has to be there. */
  #settle({ from, ref }: Hold, postId: string): boolean {
    const { claims, states, store } = this.#p;
    return store().tx((t) => {
      if (claims.of(t, { from, ref })?.state !== 'unresolved') return false;
      claims.end(t, { from, ref }, 'posted', postId);
      const id = pressOf(ref);
      if (from === 'browser' && claims.ofPress(t, id).some((h) => h.state !== 'ended')) return false;
      const row = t.prepare('SELECT state FROM actions WHERE id = ?').get([id]);
      if (row?.['state'] === 'unconfirmed')
        states().resolve(t, id, 'confirmed', 'lookup', { providerMessageId: postId });
      return true;
    });
  }
}
