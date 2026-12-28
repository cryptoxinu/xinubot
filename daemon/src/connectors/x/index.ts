import type { JsonObject } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { isObject, textIn } from '../shared/api-reader.ts';
import { AccountWork, type Under, type WorkParts, accountsOf } from '../shared/account-work.ts';
import type { Going, XApi, XPost } from './api.ts';

export const X = 'x';

/** `accounts.config.x`: whose account it is, as X said at the sign-in. */
export interface XWho {
  id: string;
  /** Without the "@". */
  handle: string;
  /** The app at X is this account's own, so that its own data cost the low price. */
  ownApp: boolean;
}
/** Null for a row that never signed in. */
export function whoOf(a: Pick<Account, 'config'>): XWho | null {
  const v = a.config['x'];
  if (!isObject(v)) return null;
  const [id, handle] = [textIn(v, 'id'), textIn(v, 'handle')];
  // Older sign-ins assumed the app belonged to the user. A sign-in proves only who the user is.
  return id === '' || handle === '' ? null : { id, handle, ownApp: false };
}
export const whoIn = (w: XWho): JsonObject => ({ ...w });

/** The account of this name, when it is one of X in this space and not on its way out. */
export function xRow(r: Reader, id: string, space?: string): Account {
  const a = findRow(r, id);
  if (a?.kind !== X || a.state === 'removing' || (space !== undefined && a.space !== space))
    throw new XinuError('not_found', 'there is no such X account');
  return a;
}
export const xAccounts = (r: Reader, space: string): Account[] => accountsOf(r, X, space);

/** The owner's accounts at X, each asked with its own sign-in. */
export class XConnector {
  readonly api: XApi;
  readonly #work: AccountWork;
  constructor(p: WorkParts & { api: XApi }) {
    this.api = p.api;
    this.#work = new AccountWork(p);
  }

  /** One piece of work with one account, and who that is. */
  at<T>(a: Account, work: (c: Credentials, me: XWho) => Promise<T>, under?: Under): Promise<T> {
    const me = whoOf(a);
    if (me === null)
      return Promise.reject(new XinuError('needs_sign_in', 'nobody has signed in to X there yet'));
    return this.#work.at(a, (c) => work(c, me), under);
  }

  mine(a: Account, limit: number, g: Going, under?: Under): Promise<XPost[]> {
    return this.at(a, (c, me) => this.api.mine(c, me.id, limit, me.ownApp, g), under);
  }
  /** `to`: only what stands under this post, among the newest that name the account. */
  async naming(
    a: Account,
    o: { limit: number; names: boolean; to?: string },
    g: Going,
    under?: Under,
  ): Promise<XPost[]> {
    const all = await this.at(
      a,
      (c, me) => this.api.naming(c, me.id, o.limit, { own: me.ownApp, names: o.names }, g),
      under,
    );
    return o.to === undefined ? all : all.filter((p) => p.answers === o.to || p.conversationId === o.to);
  }
  /** The post, and what was said around it. Two requests, and each pays for itself. */
  async conversation(
    a: Account,
    o: { postId: string; limit: number; names: boolean },
    g: Going,
    under?: Under,
  ): Promise<{ post: XPost; others: XPost[] }> {
    return this.at(
      a,
      async (c) => {
        const post = await this.api.one(c, o.postId, { names: o.names }, g);
        if (o.limit <= 1) return { post, others: [] };
        const all = await this.api.conversation(c, post.conversationId, o.limit - 1, { names: o.names }, g);
        return { post, others: all.filter((p) => p.id !== post.id) };
      },
      under,
    );
  }
  one(a: Account, id: string, o: { names?: boolean }, g: Going, under?: Under): Promise<XPost> {
    return this.at(a, (c) => this.api.one(c, id, o, g), under);
  }
  /** An own post, read right before it is corrected. */
  look(a: Account, id: string, g: Going, under?: Under): Promise<XPost> {
    return this.at(a, (c) => this.api.one(c, id, { correction: true }, g), under);
  }
}

/** Whether its author has called the account: named it, as X itself lists it, or quoted a post of it. */
export const hasNamed = (p: XPost, me: Pick<XWho, 'id'>): boolean => p.named.some((n) => n.id === me.id);
