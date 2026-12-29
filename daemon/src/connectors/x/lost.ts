import { withDeadline } from '../../clock.ts';
import { type Reader, isBlanked, readAction } from '../../engine/rows.ts';
import type { ActionStates } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import type { XPost } from './api.ts';
import { type Claims, type Hold, type OtherWords, digestOfPost, lostBefore, pressOf } from './claims.ts';
import { type XConnector, whoOf, xRow } from './index.ts';
import type { Payer } from './meter.ts';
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
}

/** X writes three signs in another way in what it gives back. */
const plain = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
/** X puts addresses of its own in the place of every link, and one more at the end for a picture. */
const withoutLinks = (text: string): string => text.replaceAll(/https?:\/\/\S+/gi, ' ').trim();

export class LostPosts {
  readonly #p: LostParts;
  /** When each was last looked for, and where. */
  readonly #asked = new Map<string, number>();
  constructor(p: LostParts) {
    this.#p = p;
  }

  /**
   * Throws where the first post of this order stands on X, and says where. The next time the owner or the bot sends the second
   * one, it goes: then they know. Where nobody can tell it returns, and the ordinary question about an earlier copy is asked.
   * `accounts`: where to look for one that went out through the browser.
   */
  async look(q: OtherWords, accounts: readonly string[], by: Payer): Promise<void> {
    const lost = this.#p.store().readTx((r) => lostBefore(r, q));
    const found: string[] = [];
    for (const account of new Set(lost.flatMap((h) => (h.account === null ? accounts : [h.account])))) {
      const here = lost.filter((h) => (h.account ?? account) === account && this.#isDue(h, account));
      if (here.length > 0) found.push(...(await this.#find(here, account, by)));
    }
    const [url] = found;
    if (url !== undefined)
      throw new XinuError(
        'duplicate_unresolved',
        `The first post of this order is on X already: ${url}. If this one is to be there as well, send it again.`,
        { stands: url },
      );
  }

  #isDue(hold: Hold, account: string): boolean {
    const now = this.#p.clock.now();
    const key = `${hold.id} ${account}`;
    if (now - (this.#asked.get(key) ?? -Infinity) < AGAIN_MS) return false;
    const [oldest] = this.#asked.keys();
    if (this.#asked.size >= MOST_ASKED && oldest !== undefined) this.#asked.delete(oldest);
    this.#asked.set(key, now);
    return true;
  }
  /** The addresses of those that stand there. Each of them is settled. */
  async #find(lost: readonly Hold[], account: string, by: Payer): Promise<string[]> {
    const { clock, store, x, log } = this.#p;
    try {
      const row = store().readTx((r) => xRow(r, account));
      const posts = await withDeadline(
        ...([clock, LOOK_MS, x.mine(row, NEWEST, { by, beside: true })] as const),
        () => new XinuError('timeout', 'X did not answer in time'),
      );
      return lost.flatMap((hold) => {
        const post = store().readTx((r) => posts.find((p) => this.#isIt(r, hold, account, p)));
        if (post === undefined) return [];
        this.#settle(hold, post.id);
        return [`https://x.com/${whoOf(row)?.handle ?? 'i'}/status/${post.id}`];
      });
    } catch (e) {
      log().error('x.look_for_lost', e, { account, holds: lost.map((h) => h.id) });
      return [];
    }
  }
  /** It says the same, it came there since, and no other post from here is known to be that one. */
  #isIt(r: Reader, hold: Hold, account: string, post: XPost): boolean {
    // A later position must answer its predecessor. A standalone post cannot prove it.
    if (hold.from === 'browser' && pressOf(hold.ref) !== hold.ref) return false;
    if (post.repost === true || post.answers !== undefined) return false;
    if ((post.at ?? bornAt(post.id)) < hold.at - APART_MS) return false;
    if (this.#p.claims.isOurs(r, account, post.id)) return false;
    const said = plain(post.text);
    if (digestOfPost(r, said) === hold.textDigest) return true;
    const words = withoutLinks(this.#wordsOf(r, hold) ?? '');
    return words !== '' && digestOfPost(r, words) === digestOfPost(r, withoutLinks(said));
  }
  /** What it said, where that is kept: of a press in the browser it is not, and after a purge neither. */
  #wordsOf(r: Reader, { from, ref }: Hold): string | null {
    if (from !== 'action') return null;
    const a = readAction(r, ref);
    const bytes = isBlanked(a) ? null : this.#p.blobs().readNow(a.payloadBlob);
    return bytes === null ? null : new TextDecoder().decode(bytes);
  }
  /** The claim and its action together, so that its card says that it stands. Of a thread every post has to be there. */
  #settle({ from, ref }: Hold, postId: string): void {
    const { claims, states, store } = this.#p;
    store().tx((t) => {
      if (claims.of(t, { from, ref })?.state !== 'unresolved') return;
      claims.end(t, { from, ref }, 'posted', postId);
      const id = pressOf(ref);
      if (from === 'browser' && claims.ofPress(t, id).some((h) => h.state !== 'ended')) return;
      const row = t.prepare('SELECT state FROM actions WHERE id = ?').get([id]);
      if (row?.['state'] === 'unconfirmed')
        states().resolve(t, id, 'confirmed', 'lookup', { providerMessageId: postId });
    });
  }
}
