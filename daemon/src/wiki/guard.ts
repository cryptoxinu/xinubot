import { findRow, rootOf, signInOf } from '../connections/rows.ts';
import type { Account } from '../connections/types.ts';
import { signedItem, signingOf } from '../policy/signed-items.ts';
import { wikiKey, wikiKinds } from '../policy/wiki-items.ts';
import type { Reader, Switch, WikiKind } from './types.ts';

/** What the owner has signed for the wiki of a space. Null: it is off. */
export function switchOf(r: Reader, space: string): Switch | null {
  const kinds = wikiKinds(signedItem(r, 'thing_setting', wikiKey(space)));
  const signing = kinds === null ? null : signingOf(r, 'thing_setting', wikiKey(space));
  return kinds === null || signing === null ? null : { kinds, ...signing };
}

/** Under which signature, and which sign-ins, a piece of work began (rule 2). */
export interface Began {
  space: string;
  signing: string;
  accounts: readonly { id: string; signIn: string; generations: string }[];
}
const generationsOf = (r: Reader, a: Account): string => `${a.generation}.${rootOf(r, a).generation}`;
export const isUsable = (r: Reader, a: Account): boolean =>
  !a.paused && a.state === 'ok' && !rootOf(r, a).paused;
export const began = (r: Reader, space: string, s: Switch, accounts: readonly Account[]): Began => ({
  ...{ space, signing: s.id },
  accounts: accounts.map((a) => ({ id: a.id, signIn: signInOf(r, a), generations: generationsOf(r, a) })),
});
/** Asked before each request and in each commit. When it says no, the work is thrown away and no position moves. */
export function stillHolds(r: Reader, b: Began, kinds: readonly WikiKind[] = []): boolean {
  const now = switchOf(r, b.space);
  if (now?.id !== b.signing || !kinds.every((k) => now.kinds.includes(k))) return false;
  return b.accounts.every(({ id, signIn, generations }) => {
    const a = findRow(r, id);
    return (
      a?.space === b.space &&
      isUsable(r, a) &&
      signInOf(r, a) === signIn &&
      generationsOf(r, a) === generations
    );
  });
}
