import type { CodeMatch, SignedAuthority } from '@xinu/proto';
import { type Reader, readAction } from '../../engine/rows.ts';
import { sameJson } from '../../policy/case.ts';
import { authorityOf } from '../../policy/verify.ts';
import { Registry } from '../../registry.ts';

// Codes that somebody sends for a sign-in (R-064, R-492). They go to the module that fills them in and to nothing else.

/**
 * What shows that a sign-in is under way: what the owner signed for it, or the id of the row that the module which types it has
 * written. The second is asked of that module alone, so an id that somebody else names opens nothing.
 */
export type SignInProof = SignedAuthority | { signIn: string };
/** `ended`: when it worked. Null: it waits for its code now. */
export interface SignInKnown {
  space: string;
  account: string;
  began: number;
  ended: number | null;
}

/** `account`: the mailbox or the chat that is asked. */
export interface CodesSince {
  space: string;
  account: string;
  notBefore: number;
}
export interface SentCode {
  sender: string;
  code: string;
}
/** What a connector has whose messages can bring a code. Neither is ever a tool. */
export interface CodeReader {
  /** The one code that the signed sender has sent since the sign-in began. In doubt null, and then the owner types it. */
  latestCode(m: CodeMatch, proof: SignInProof): Promise<string | null>;
  /** For the one comparison with a code that the owner has typed: who sent codes since then, five at the most. */
  codesSince(q: CodesSince, proof: SignInProof): Promise<SentCode[]>;
}

/** What the owner has signed about codes. The credential broker (L18b) registers it; without it no code is read at all. */
export interface CodeRule {
  /** Whether codes of this sender in this mailbox may be read for this account now. */
  reads(r: Reader, m: Pick<CodeMatch, 'space' | 'account' | 'source' | 'sender'>): boolean;
  /** Whether it may be looked for where the code of this sign-in came from. `account`: the one that is signed in to. */
  compares(r: Reader, q: { space: string; account: string }): boolean;
  /** A sign-in that was typed by code and waits for its code, or has just worked. Null for any other. */
  signIn?(r: Reader, id: string): SignInKnown | null;
}
const rules = new Registry<'codes', CodeRule>('rule for codes');
export const registerCodeRule = (rule: CodeRule): void => rules.add('codes', rule);
export const codeRule = (): CodeRule | null => rules.get('codes') ?? null;

/** A code is good for no longer, and nothing older is looked at. */
export const FRESH_MS = 5 * 60_000;

export interface SignIn {
  account: string;
  began: number;
}
/**
 * The sign-in that this proof is of, or null: what the owner has signed for something else opens no mailbox.
 * `over`: one that has just worked counts, too.
 */
export function signInOf(
  r: Reader,
  { space, account }: { space: string; account?: string },
  proof: SignInProof,
  o: { now: number; over: boolean },
): SignIn | null {
  if ('signIn' in proof) {
    const known = codeRule()?.signIn?.(r, proof.signIn) ?? null;
    if (known?.space !== space || (account !== undefined && known.account !== account)) return null;
    const isNow = known.ended === null || (o.over && known.ended >= o.now - FRESH_MS);
    return isNow ? { account: known.account, began: known.began } : null;
  }
  const rows = r
    .prepare(
      `SELECT id, account, dispatched_at FROM actions
       WHERE tool = 'sign_in' AND space = ? AND dispatched_at IS NOT NULL
         AND (state = 'dispatched' OR (? AND state = 'confirmed' AND confirmed_at >= ?))
       ORDER BY dispatched_at DESC`,
    )
    .all([space, o.over ? 1 : 0, o.now - FRESH_MS]);
  for (const row of rows) {
    const id = row['account'];
    if (typeof id !== 'string' || (account !== undefined && account !== id)) continue;
    const given = authorityOf(r, readAction(r, String(row['id'])));
    if (given !== null && sameJson(given, proof)) return { account: id, began: Number(row['dispatched_at']) };
  }
  return null;
}
