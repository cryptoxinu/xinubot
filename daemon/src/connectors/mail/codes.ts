import type { CodeMatch, SignedAuthority } from '@xinu/proto';
import { findRow, rootOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { codesOf } from '../../redact/codes.ts';
import { secretsIn } from '../../redact/pattern-redactor.ts';
import type { Store } from '../../store/index.ts';
import {
  type CodeReader,
  type CodesSince,
  FRESH_MS,
  type SentCode,
  codeRule,
  signInOf,
} from '../shared/codes.ts';
import { readBody } from './extract.ts';
import { type MailConnector, mailRow } from './index.ts';
import type { Head, MailBackend, Whole } from './types.ts';

// The code that a site sends by mail while its owner signs in there (rule 38). No code is kept, logged or put into an error,
// and no link is followed.

export interface CodeParts {
  clock: Clock;
  store: () => Store;
  mail: Pick<MailConnector, 'at'>;
  log: () => Logger;
}

/** The newest of one sender. A second one with a code already makes it a question for the owner. */
const MOST_OF_SENDER = 10;
/** The newest in the inbox, for the comparison. */
const MOST_NEW = 20;
const MOST_GIVEN = 5;

interface Allowed {
  a: Account;
  binding: number;
  /** Nothing that came at this time or before. */
  after: number;
}
interface Held extends SentCode {
  id: string;
  date: number;
}

/** The sign-in codes in what the owner sees of a mail. Of one that could not be read whole nobody knows how many it has. */
export function codesIn(w: Pick<Whole, 'subject' | 'body'>): string[] {
  if (w.body.cut) return [];
  const text = `${w.subject}\n${readBody(w.body).text}`;
  const found = secretsIn(text).filter((f) => f.kind === 'one_time_code');
  return [...new Set(found.flatMap((f) => codesOf(text.slice(f.start, f.end))))];
}

export class MailCodes implements CodeReader {
  readonly #p: CodeParts;
  /** The mails whose code was given, by their ids, and when. */
  readonly #given = new Map<string, number>();
  /** What came before this start may have been given before it, and nobody wrote that down: its owner types it. */
  readonly #startedAt: number;

  constructor(p: CodeParts) {
    this.#p = p;
    this.#startedAt = p.clock.now();
  }

  async latestCode(m: CodeMatch, authority: SignedAuthority): Promise<string | null> {
    const allowed = (): Allowed | null =>
      this.#allowed(m.source, m, (r, now) => {
        const signIn = signInOf(r, m, authority, { now, over: false });
        return signIn !== null && codeRule()?.reads(r, m) === true ? signIn.began : null;
      });
    const may = allowed();
    if (may === null) return null;
    const isTheirs = (h: Head): boolean => isThere(h) && h.from?.handle.value === m.sender;
    const after = Math.max(may.after, this.#startedAt);
    const held = await this.#read(may, async (b, c) => {
      const heads = await b.search(c, { from: m.sender }, MOST_OF_SENDER);
      return withCodes(
        b,
        c,
        may,
        heads.filter((h) => isTheirs(h) && h.date > after).map((h) => h.id),
      );
    });
    const [only, ...more] = held.filter((h) => h.sender === m.sender && !this.#given.has(keyOf(may, h)));
    // The owner may have stopped it, or the sign-in may be over, while the mailbox was read.
    if (only === undefined || more.length > 0 || allowed() === null) return null;
    if (this.#p.clock.now() - only.date > FRESH_MS) return null;
    this.#give(keyOf(may, only));
    return only.code === MANY ? null : only.code;
  }

  async codesSince(q: CodesSince, authority: SignedAuthority): Promise<SentCode[]> {
    const allowed = (): Allowed | null =>
      this.#allowed(q.account, q, (r, now) => {
        const signIn = signInOf(r, { space: q.space }, authority, { now, over: true });
        if (signIn === null) return null;
        const { account, began } = signIn;
        return codeRule()?.compares(r, { space: q.space, account }) === true ? began : null;
      });
    const may = allowed();
    if (may === null) return [];
    const held = await this.#read(may, async (b, c) => {
      const { ids } = await b.inboxSince(c, may.after, MOST_NEW);
      return withCodes(b, c, may, ids);
    });
    if (allowed() === null) return [];
    return held
      .filter((h) => h.code !== MANY)
      .slice(0, MOST_GIVEN)
      .map(({ sender, code }) => ({ sender, code }));
  }

  /** The mailbox that may be asked now, or null. `began`: when the sign-in began that this is for, if it may be. */
  #allowed(
    id: string,
    { space, notBefore }: { space: string; notBefore: number },
    began: (r: Reader, now: number) => number | null,
  ): Allowed | null {
    const now = this.#p.clock.now();
    return this.#p.store().readTx((r) => {
      const at = began(r, now);
      if (at === null || findRow(r, id) === null) return null;
      try {
        const a = mailRow(r, id, space);
        const root = rootOf(r, a);
        if ([a, root].some((x) => x.paused || x.state !== 'ok')) return null;
        return { a, binding: root.binding, after: Math.max(notBefore, at, now - FRESH_MS) };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return null;
        throw e;
      }
    });
  }
  /** What cannot be read now holds no code, and the owner is asked for it. */
  async #read(
    { a, binding }: Allowed,
    work: (b: MailBackend, c: Credentials) => Promise<Held[]>,
  ): Promise<Held[]> {
    try {
      return await this.#p.mail.at(a, work, { binding });
    } catch (e) {
      this.#p.log().error('mail.codes', e, { account: a.id });
      return [];
    }
  }
  #give(key: string): void {
    const now = this.#p.clock.now();
    // What is older than a code can be is asked for no more.
    for (const [k, at] of this.#given) if (now - at > 2 * FRESH_MS) this.#given.delete(k);
    this.#given.set(key, now);
  }
}

/** In the place of the code of a mail that holds several. */
const MANY = '';
const keyOf = ({ a }: Allowed, { id }: Held): string => `${a.id} ${id}`;
/** It came in, and lies where the owner would look. */
const isThere = (h: Head): boolean => !h.sent && !h.draft && !h.away;

/** Those of these mails that bring a code and are of whom they name, as the receiving server says. */
async function withCodes(
  b: MailBackend,
  c: Credentials,
  { after }: Allowed,
  ids: readonly string[],
): Promise<Held[]> {
  const out: Held[] = [];
  for (const id of ids) {
    const w = await orGone(b.message(c, id));
    if (w === null || w.from === null || w.authenticated !== 'pass') continue;
    if (!isThere(w) || w.date <= after) continue;
    const [code, ...more] = codesIn(w);
    if (code === undefined) continue;
    out.push({ id, date: w.date, sender: w.from.handle.value, code: more.length === 0 ? code : MANY });
  }
  return out;
}
/** Null for one that was deleted meanwhile. */
async function orGone(work: Promise<Whole>): Promise<Whole | null> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}
