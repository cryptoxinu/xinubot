import { named } from '../gateway/card-lines.ts';
import type { Tx } from '../store/index.ts';
import { type SignInAct, rowsOf } from './sign-ins.ts';

type Said = { account: string; at: string; added?: true; act?: SignInAct } | { program: string };

/**
 * What devices that were never the owner's did to the sign-ins of the models. No code takes it back: whose account it is
 * now, and whether a key is still wanted, only the owner knows.
 */
export function namedOfSignIns(t: Tx, devices: readonly string[]): string[] {
  const all = t
    .prepare(
      `SELECT body FROM audit_log WHERE kind = 'sign_in'
         AND body ->> 'deviceId' IN (SELECT value FROM json_each(?)) ORDER BY n`,
    )
    .all([JSON.stringify(devices)])
    .map((row) => JSON.parse(String(row['body'])) as Said);
  const ofSignIns = all.flatMap((s) => ('program' in s ? [] : [s]));
  const there = new Set(rowsOf(t).map((x) => x.id));
  const [added, gone, other, out, renamed] = [
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
  ];
  for (const [account, said] of Map.groupBy(ofSignIns, (s) => s.account)) {
    const did = (...acts: SignInAct[]): boolean =>
      said.some((s) => s.act !== undefined && acts.includes(s.act));
    const at = said[0]?.at ?? '';
    // One that it added and took away again is as it was.
    if (said.some((s) => s.added === true)) {
      if (there.has(account)) added.add(at);
    } else if (did('take_away')) gone.add(at);
    else if (did('start', 'code')) other.add(at);
    else if (did('sign_out')) out.add(at);
    else if (did('rename')) renamed.add(at);
  }
  const line = (places: Set<string>, words: (all: string) => string): string[] =>
    places.size === 0 ? [] : [words(named([...places]))];
  return [
    ...line(added, (at) => `It added a sign-in at ${at}. Remove it if you do not want it.`),
    ...line(gone, (at) => `It took a sign-in at ${at} away. Sign in there again.`),
    ...line(other, (at) => `It signed in at ${at} again. Sign out there and in again.`),
    ...line(out, (at) => `It signed out at ${at}. Sign in there again.`),
    ...line(renamed, (at) => `It gave a sign-in at ${at} another name. Look at it under your models.`),
    ...(all.length > ofSignIns.length
      ? ['It had the program of a plan put in place. It is the one that you would have got too.']
      : []),
  ];
}
