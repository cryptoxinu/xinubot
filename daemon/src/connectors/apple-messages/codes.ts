import type { CodeMatch, SignedAuthority, TextMessage } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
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
import { type TextConnector, textRow } from './connector.ts';
import { normal } from './members.ts';

// The code that a site sends by text while its owner signs in there (R-669). No code is kept, logged or put into an error,
// and no tool of a bot reaches this.

export interface CodeParts {
  clock: Clock;
  store: () => Store;
  texts: TextConnector;
  log: () => Logger;
}
/** The newest of these chats, and the newest texts of each. More in five minutes makes it a question for the owner. */
const MOST_CHATS = 20;
const MOST_TEXTS = 10;
const MOST_GIVEN = 5;

interface Allowed {
  a: Account;
  /** Nothing that came at this time or before. */
  after: number;
}
interface Held extends SentCode {
  id: string;
}

/** The sign-in codes in one text. */
export function codesIn(text: string): string[] {
  const found = secretsIn(text).filter((f) => f.kind === 'one_time_code');
  return [...new Set(found.flatMap((f) => codesOf(text.slice(f.start, f.end))))];
}

export class TextCodes implements CodeReader {
  readonly #p: CodeParts;
  /** The texts whose code was given, by their ids, and when. */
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
    const sender = normal(m.sender);
    const held = (await this.#read({ ...may, after: Math.max(may.after, this.#startedAt) })).filter(
      (h) => h.sender === sender && !this.#given.has(h.id),
    );
    const [only, ...more] = held;
    // The owner may have stopped it, or the sign-in may be over, while the texts were read.
    if (only === undefined || more.length > 0 || allowed() === null) return null;
    this.#give(only.id);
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
    const held = await this.#read(may);
    if (allowed() === null) return [];
    return held
      .filter((h) => h.code !== MANY)
      .slice(0, MOST_GIVEN)
      .map(({ sender, code }) => ({ sender, code }));
  }

  /** The connection that may be asked now, or null. `began`: when the sign-in began that this is for, if it may be. */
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
        const a = textRow(r, id, space);
        if (a.paused || a.state !== 'ok') return null;
        return { a, after: Math.max(notBefore, at, now - FRESH_MS) };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return null;
        throw e;
      }
    });
  }
  /** The newest first. What cannot be read now holds no code, and the owner is asked for it. */
  async #read({ a, after }: Allowed): Promise<Held[]> {
    const { texts, log } = this.#p;
    try {
      const chats = (await texts.chats(a, MOST_CHATS)).filter((c) => !c.group && c.lastAt > after);
      const all: TextMessage[] = [];
      for (const c of chats) all.push(...(await texts.history(a, [c.chat], { limit: MOST_TEXTS })));
      return all
        .filter((m) => m.at > after && m.sender !== 'owner')
        .toSorted((x, y) => y.at - x.at)
        .flatMap((m) => {
          const [code, ...more] = codesIn(m.text);
          if (code === undefined) return [];
          return [{ id: m.id, sender: normal(m.sender), code: more.length === 0 ? code : MANY }];
        });
    } catch (e) {
      log().error('texts.codes', e, { account: a.id });
      return [];
    }
  }
  #give(id: string): void {
    const now = this.#p.clock.now();
    // What is older than a code can be is asked for no more.
    for (const [k, at] of this.#given) if (now - at > 2 * FRESH_MS) this.#given.delete(k);
    this.#given.set(id, now);
  }
}
/** In the place of the code of a text that holds several. */
const MANY = '';
