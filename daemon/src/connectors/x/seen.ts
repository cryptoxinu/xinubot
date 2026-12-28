import type { Clock } from '../../ports.ts';
import type { XPost } from './api.ts';
import type { XWho } from './index.ts';

/** Whether a program may answer it: X lets one answer whoever named or quoted the account, and the account itself. */
export type Called = 'mine' | 'called' | 'not_called';
export interface Seen {
  post: XPost;
  called: Called;
  at: number;
}
/** For as long a post that was read is not paid for again. */
const FRESH_MS = 5 * 60_000;
const MOST = 200;

/** The posts that drafts are about, as they were read last. Only in memory: a post of somebody else is kept nowhere. */
export class SeenPosts {
  readonly #clock: Clock;
  readonly #all = new Map<string, Seen>();
  constructor(clock: Clock) {
    this.#clock = clock;
  }
  put(account: string, id: string, post: XPost, called: Called): Seen {
    const now = this.#clock.now();
    for (const [key, { at }] of this.#all) if (now - at > FRESH_MS) this.#all.delete(key);
    const [oldest] = this.#all.keys();
    if (this.#all.size >= MOST && oldest !== undefined) this.#all.delete(oldest);
    const seen = { post, called, at: now };
    // By every version, for a draft names the one that it was made for.
    for (const key of new Set([id, post.id, ...post.versions])) this.#all.set(`${account} ${key}`, seen);
    return seen;
  }
  get(account: string, id: string): Seen | null {
    const seen = this.#all.get(`${account} ${id}`);
    return seen === undefined || this.#clock.now() - seen.at > FRESH_MS ? null : seen;
  }
  /** Post ids are global. A browser press may name any version, without naming an account. */
  versionsOf(id: string): string[] {
    const ids = new Set<string>();
    for (const { post } of new Set(this.#all.values())) {
      if (post.id !== id && !post.versions.includes(id)) continue;
      for (const version of post.versions) ids.add(version);
    }
    return [...ids.add(id)];
  }
}
export const newestOf = (p: XPost): string => p.versions.at(-1) ?? p.id;
/** Why X takes no correction of it. Null: it does. */
export function noCorrection(p: XPost, now: number): string | null {
  const other =
    'You can take it back and post it anew instead: these are two steps, and likes and answers stay with the old one';
  if (p.edits === null || !p.edits.may) return `X does not let this post be corrected. ${other}`;
  if (p.edits.until <= now) return `The time in which X takes a correction is over. ${other}`;
  return p.edits.left > 0 ? null : `This post was corrected as often as X lets it be. ${other}`;
}
export const isMine = (p: XPost, me: Pick<XWho, 'id'>): boolean => p.authorId === me.id;
