import type { CanSend, Receipt, SendTarget, XTarget } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { mustBeSignIn, signInOf, stateOf } from '../../connections/rows.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { typeByEnding } from '../../find/kinds.ts';
import type { Logger } from '../../log.ts';
import { type ByRun, type Outgoing, type Sender, type Written, bytesOf } from '../../outbound/senders.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import type { Going, XPost } from './api.ts';
import { type Ref, likeOf } from './claims.ts';
import { type DraftingParts, type XDrafting, questionShown } from './drafting.ts';
import { type XWho, hasNamed, whoOf, xRow } from './index.ts';
import { LOOK_FIRST, isLooked, mustBeLooked } from './looked.ts';
import type { LostPosts } from './lost.ts';
import type { Meter } from './meter.ts';
import { XRefused, XUnsure } from './refusals.ts';
import { newestOf, noCorrection } from './seen.ts';
import { hasLink, isLong, looksOf, wouldRefuse } from './text.ts';

export interface XSendParts extends DraftingParts {
  drafting: XDrafting;
  lost: LostPosts;
  meter: Meter;
  blobs: () => Pick<BlobStore, 'open'>;
  log: () => Logger;
}
type Ended = NonNullable<ReturnType<NonNullable<Sender['whyNot']>>>;
/** Of a run that is over: the owner sends a draft when they like. */
const payer = (a: Pick<Action, 'runId' | 'stepId'>): Going => ({
  by: { runId: a.runId, stepId: a.stepId },
  beside: true,
});
const refOf = (a: Pick<Action, 'id'>): Ref => ({ from: 'action', ref: a.id });
const xIn = (t: SendTarget): XTarget => {
  if (t.channel !== 'x') throw new XinuError('unsupported', 'this is no post on X');
  return t;
};
const MOST_WHYS = 500;

/** What the owner has said yes to goes out on X once: claimed first, asked of X once, and never found out by asking again. */
export class XSender implements Sender {
  readonly #p: XSendParts;
  /** Why X did not take an action, for the card that is open again a moment later. */
  readonly #whys = new Map<string, Ended>();
  /** Until when X takes nothing more of an account. */
  readonly #waits = new Map<string, number>();

  constructor(p: XSendParts) {
    this.#p = p;
  }

  readonly series = {
    /** A correction is one post, and so is what is done by hand. */
    next: (target: SendTarget): SendTarget | null => {
      const { channel, account, edits, byHand } = xIn(target);
      return edits === undefined && byHand === undefined ? { channel, account, attachments: [] } : null;
    },
    goesOn: (r: Reader, target: SendTarget, stand: readonly string[]): SendTarget => {
      const last = stand.at(-1);
      if (last === undefined) return target;
      const { channel, account } = xIn(target);
      const postId = this.#p.claims.postOf(r, last);
      const me = whoOf(xRow(r, account));
      const plain = { channel, account, attachments: [] };
      // The owner said that it stands there, and nobody knows what X calls it: what is left begins anew.
      return postId === null || me === null ? plain : { ...plain, replyTo: { postId, author: me.handle } };
    },
  };

  mayGo(r: Reader, m: Outgoing): void {
    const target = xIn(m.target);
    mustBeLooked(r, m.account);
    this.#p.claims.mustBeFree(
      r,
      likeOf(target, m.intentId, m.textDigest),
      m.actionId === null ? null : { from: 'action', ref: m.actionId },
    );
    const until = this.#waits.get(m.account) ?? 0;
    const seconds = Math.ceil((until - this.#p.clock.now()) / 1000);
    if (seconds > 0)
      throw new XinuError('provider_capacity', `X takes no more posts for ${seconds} seconds`, { seconds });
  }

  /** What answers or corrects something has its place, and the claim finds another one there by that. */
  async lookFirst({ account, target, intentId, textDigest, writtenAt }: Written, by: ByRun): Promise<void> {
    const { replyTo, edits, byHand } = xIn(target);
    if (replyTo !== undefined || edits !== undefined || byHand !== undefined) return;
    await this.#p.lost.look({ intentId, texts: [textDigest], writtenAt }, [account], by);
  }

  /** What X would refuse for certain is said before anybody is asked for a yes, and so is a price that nobody knows. */
  async canSend(given: SendTarget, bytes?: Uint8Array, by?: ByRun): Promise<CanSend> {
    const target = xIn(given);
    if (target.byHand !== undefined) return 'copy_only';
    const row = this.#p.store().readTx((r) => xRow(r, target.account));
    // The right to write is asked for when the first post is to go.
    if (whoOf(row) === null || stateOf(row).use !== 'read_write') return 'out_of_scope';
    const text = new TextDecoder().decode(bytes ?? new Uint8Array());
    const no = wouldRefuse(looksOf(text), target.attachments.length);
    if (no !== null) throw new XinuError('too_large', no);
    for (const file of target.attachments) pictureOf(file);
    const { replyTo, edits } = target;
    let mine = replyTo === undefined;
    if (replyTo !== undefined && by !== undefined) {
      if (by.typedAnswer !== true) {
        const { called } = await this.#p.drafting.look(target.account, replyTo.postId, by);
        mine = called === 'mine';
        if (called === 'not_called') return 'copy_only';
      }
      // X lets a program answer each such post once.
      if (!mine && this.#p.store().readTx((r) => this.#p.claims.hasAnswered(r, replyTo.postId)))
        return 'copy_only';
    }
    this.costOf(target, text, mine);
    if (edits !== undefined) this.#p.meter.most({ op: 'look' });
    return 'ok';
  }
  /** The most that it can cost, in micro-dollars. Throws `price_unknown`. */
  costOf(target: XTarget, text: string, mine: boolean): number {
    const op = target.edits !== undefined ? 'correction' : mine ? 'post' : 'answer';
    const pictures = target.attachments.length;
    return (
      this.#p.meter.most({ op, link: hasLink(text) }) +
      (pictures === 0
        ? 0
        : pictures * (this.#p.meter.most({ op: 'media' }) + this.#p.meter.most({ op: 'media_note' })))
    );
  }

  /**
   * A correction is for the version that the owner has seen. When X has a newer one, the draft goes to that and its card is
   * drawn anew. It goes by what was read for the card a moment ago.
   */
  liveTarget(given: SendTarget): Promise<SendTarget> {
    const target = xIn(given);
    const seen = target.edits === undefined ? null : this.#p.seen.get(target.account, target.edits);
    if (seen === null) return Promise.resolve(target);
    const no = noCorrection(seen.post, this.#p.clock.now());
    if (no !== null) return Promise.reject(new XinuError('unsupported', no));
    return Promise.resolve({ ...target, edits: newestOf(seen.post) });
  }

  async send(a: Action, key: string, _: unknown, signal: AbortSignal): Promise<Receipt> {
    const { store, claims, x } = this.#p;
    const self = refOf(a);
    const line = { isOut: false };
    try {
      const { row, signIn } = this.#rowOf(a);
      const text = new TextDecoder().decode(bytesOf(a));
      const target = xIn(a.target as unknown as SendTarget);
      const under = { signal, signIn };
      await x.at(row, (c, me) => this.#post(a, { c, me, target, text, key, signIn, line }), under);
    } catch (e) {
      const own = store().tx((t) => {
        // It was stopped while X still had it, so nobody has read the answer.
        if (line.isOut) claims.doubt(t, self);
        // Whatever else ended it is a clear no, or came before the first byte.
        else if (claims.of(t, self)?.state === 'claimed') claims.end(t, self, 'refused');
        return claims.of(t, self);
      });
      if (own?.state === 'unresolved') throw e instanceof XUnsure ? e : new XUnsure();
      // The account was only paused with the last byte.
      if (own?.ended !== 'posted') {
        this.#noteWhy(a, e);
        throw e instanceof EffectNotApplied ? e : Object.assign(new EffectNotApplied(), { cause: e });
      }
    }
    return this.#receipt(store().readTx((r) => claims.postOf(r, a.id)) ?? '', 'submitted');
  }
  async #post(
    a: Action,
    q: {
      c: Credentials;
      me: XWho;
      target: XTarget;
      text: string;
      key: string;
      signIn: string;
      line: { isOut: boolean };
    },
  ): Promise<void> {
    const { c, target, text, line } = q;
    const { x, clock, claims, store } = this.#p;
    const g = payer(a);
    if (target.byHand !== undefined) throw new XinuError('unsupported', 'this is for the owner to do');
    if (target.edits !== undefined)
      mustBeSeen(await this.#lately(q, target.edits, g), target.edits, clock.now());
    const before =
      target.follows === undefined
        ? undefined
        : store().readTx((r) => claims.postOf(r, target.follows ?? ''));
    if (before === null)
      throw new XinuError('conflict', 'nobody knows what X calls the post before this one');
    const answers = target.replyTo?.postId ?? before;
    const mine =
      target.replyTo === undefined ||
      this.#p.seen.get(target.account, target.replyTo.postId)?.called === 'mine';
    const media: string[] = [];
    for (const file of target.attachments) {
      const { description } = pictureOf(file);
      const parts: Uint8Array[] = [];
      for await (const part of this.#p.blobs().open(file.sha256)) parts.push(part);
      const id = await x.api.upload(c, Buffer.concat(parts), g);
      await x.api.describe(c, id, description, g);
      media.push(id);
    }
    const like = likeOf(target, a.intentId ?? '', a.textDigest ?? '');
    if (target.replyTo !== undefined) {
      const { postId, author } = target.replyTo;
      // The owner typed into a notification. A correction during the undo period needs a new answer.
      const typed = a.authorisedBy?.startsWith('answer:') === true;
      const cached = typed ? undefined : this.#p.seen.get(target.account, postId)?.post;
      const post =
        cached ??
        (typed ? await x.api.one(c, postId, { names: true }, g) : await x.api.current(c, postId, g));
      if (typed && newestOf(post) !== post.id)
        throw new XinuError(
          'approval_mismatch',
          'the post changed since you saw it, so read it again before answering',
        );
      like.versions = post.versions;
      const answer = this.#p.drafting.shown(post, q.me);
      if (answer.postId !== postId || answer.author !== author) {
        const replyTo = { postId: answer.postId, author: answer.author };
        const changed = { target: { ...target, replyTo }, shown: questionShown(answer, post.versions) };
        this.#whys.set(a.id, { words: 'The post changed. Read it again before answering.', changed });
        throw new XinuError('approval_mismatch', 'the post changed since you saw it');
      }
      if (typed && !hasNamed(post, q.me)) {
        const quoted = store().readTx((r) =>
          r
            .prepare(
              "SELECT context ->> '$.shown.quotedOwn' AS id FROM drafts WHERE action_id = ? AND account_id = ?",
            )
            .get([a.id, target.account]),
        );
        if (post.quotes === undefined || post.quotes !== quoted?.['id'])
          throw new XinuError('unsupported', 'X allows a reply only when the author names or quotes you');
      }
    }
    const claim = (): void =>
      store().tx((t) => {
        // The last word before the first byte: the same sign-in, the newest posts looked at, and no other like it.
        mustBeSignIn(t, xRow(t, target.account), q.signIn);
        mustBeLooked(t, target.account);
        // The approval was verified at dispatch. Only the exact earlier copies it names may
        // be passed here, never a new claim that arrived while the request was being prepared.
        if (a.authorisedBy?.startsWith('approval:') === true) {
          const row = t
            .prepare('SELECT body FROM approvals WHERE id = ? AND action_id = ?')
            .get([a.authorisedBy.slice('approval:'.length), a.id]);
          if (typeof row?.['body'] === 'string') {
            like.despite = parseSignedBody(row['body'], ['approval', 'approval_series']).despite ?? [];
            if (a.facts.writtenAt !== undefined) like.writtenAt = a.facts.writtenAt;
          }
        }
        claims.claim(t, refOf(a), target.account, like);
        line.isOut = true;
      });
    const post = {
      ...{ text, media },
      madeWithAi: target.attachments.some((file) => file.xPicture?.madeWithAi === true),
      ...(answers === undefined ? {} : { answers }),
      ...(target.edits === undefined ? {} : { edits: target.edits }),
    };
    let accepted = false;
    try {
      const id = await x.api.post(c, post, { key: q.key, link: hasLink(text), mine, claim }, g);
      accepted = true;
      store().tx((t) => {
        if (target.edits !== undefined) claims.corrected(t, target.edits, id);
        claims.end(t, refOf(a), 'posted', id);
      });
      if (target.edits !== undefined) this.#p.seen.forget(target.account, target.edits);
    } catch (e) {
      if (accepted || e instanceof XUnsure) store().tx((t) => claims.doubt(t, refOf(a)));
      throw e;
    } finally {
      line.isOut = false;
    }
  }
  /** As it was read for the card. After a while it is read once more, for it may have changed since. */
  async #lately(q: { c: Credentials; target: XTarget }, id: string, g: Going): Promise<XPost> {
    const seen = this.#p.seen.get(q.target.account, id);
    if (seen !== null) return seen.post;
    const post = await this.#p.x.api.one(q.c, id, { correction: true }, g);
    this.#p.seen.put(q.target.account, id, post, 'mine');
    return post;
  }
  #receipt(id: string, level: Receipt['level']): Receipt {
    return { level, ref: id === '' ? {} : { providerMessageId: id }, at: this.#p.clock.now() };
  }
  #rowOf(a: Action): { row: Account; signIn: string } {
    return this.#p.store().readTx((r) => {
      const row = xRow(r, a.account ?? '', a.space);
      if (row.binding !== a.binding)
        throw new XinuError('superseded', 'somebody else may have signed in since');
      return { row, signIn: signInOf(r, row) };
    });
  }

  /** By our own claim alone: a post that merely says the same proves nothing. */
  readBack(a: Action): Promise<Receipt | null> {
    const own = this.#p.store().readTx((r) => this.#p.claims.of(r, refOf(a)));
    const stands = own?.ended === 'posted' || own?.ended === 'there';
    return Promise.resolve(stands ? this.#receipt(own.postId ?? '', 'read_back') : null);
  }
  leftNothing(a: Action): Promise<boolean> {
    const own = this.#p.store().readTx((r) => this.#p.claims.of(r, refOf(a)));
    return Promise.resolve(own === null || own.ended === 'refused' || own.ended === 'not_there');
  }

  /** The claim follows what is known of its action, and ends by the owner's word on that (`from`: what it was before). */
  follow(t: Tx, a: Action, from: string | null): void {
    if (a.state === 'unconfirmed') this.#p.claims.doubt(t, refOf(a));
    if (from !== 'unconfirmed') return;
    if (a.state === 'confirmed') this.#p.claims.end(t, refOf(a), 'there');
    if (a.state === 'failed') this.#p.claims.end(t, refOf(a), 'not_there');
  }

  whyNot(r: Reader, a: Action): Ended | null {
    const known = this.#whys.get(a.id);
    if (known !== undefined) return known;
    if (a.stateReason === 'policy_blocked' && !isLooked(r, a.account ?? ''))
      return { words: `It was not posted. ${LOOK_FIRST}` };
    if (a.stateReason === 'duplicate_unresolved')
      return { words: 'It was not posted, because one like it may stand on X already. Look there first.' };
    return null;
  }
  #noteWhy(a: Action, e: unknown): void {
    this.#p.log().error('x.send', e, { action: a.id });
    if (e instanceof XRefused && e.why === 'wait') {
      const { seconds } = e.details ?? {};
      if (typeof seconds === 'number' && a.account !== undefined)
        this.#waits.set(a.account, this.#p.clock.now() + seconds * 1000);
    }
    // X does not always say that a post was too long for the account.
    const isNo = e instanceof XRefused && e.why === 'refused';
    const long = isNo ? isLong(looksOf(new TextDecoder().decode(bytesOf(a)))) : null;
    const words =
      e instanceof XinuError && e.code === 'not_found' && a.authorisedBy?.startsWith('answer:') === true
        ? 'Your answer was not sent. The post is no longer available on X.'
        : e instanceof XinuError && !(e instanceof ConnectionError) && e.code !== 'tool_failed'
          ? `It was not posted. ${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}.${long === null ? '' : ` ${long}`}`
          : e instanceof ConnectionError
            ? 'It was not posted. X wants you to sign in again.'
            : 'It was not posted. X could not be reached.';
    const canSend = e instanceof XRefused && e.why === 'not_called' ? { canSend: 'copy_only' as const } : {};
    const [oldest] = this.#whys.keys();
    if (this.#whys.size >= MOST_WHYS && oldest !== undefined) this.#whys.delete(oldest);
    if (!this.#whys.has(a.id)) this.#whys.set(a.id, { words, ...canSend });
  }
}

/** Throws unless the post is still the version that the owner saw, and X still takes a correction of it. */
function mustBeSeen(post: XPost, edits: string, now: number): void {
  if (newestOf(post) !== edits)
    throw new XinuError(
      'approval_mismatch',
      'the post was changed since you saw it, so read it as it is now and send again',
    );
  const no = noCorrection(post, now);
  if (no !== null) throw new XinuError('unsupported', no);
}

const PICTURES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
function pictureOf({ name, xPicture, size }: XTarget['attachments'][number]) {
  const type = typeByEnding(name);
  if (!PICTURES.has(type)) throw new XinuError('unsupported', 'only a picture can go along with a post');
  if (!xPicture?.description.trim())
    throw new XinuError('unsupported', 'draft this post again with a description for each picture');
  if (size !== undefined && size > 5 * 1024 * 1024)
    throw new XinuError('too_large', 'X takes a picture of up to 5 MB');
  return xPicture;
}
