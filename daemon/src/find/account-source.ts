import type { Labels } from '@xinu/proto';
import { findRow, isUnfinished, rootOf, stateOf } from '../connections/rows.ts';
import type { Account } from '../connections/types.ts';
import { needsOwner } from '../connectors/mail/index.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import type { Asked, Checked, Fetched, FileSource, SourceHit } from './types.ts';

/** After a question that nothing answered: with so many of its words alone, the longest first. */
const MOST_ALONE = 2;

/** The accounts of one kind that a space has, whether the part of the daemon that reads them is on or not. */
export const accountsOf = (store: Store, space: string, kind: 'mail' | 'files'): Account[] =>
  store.readTx((r) =>
    r
      .prepare("SELECT id FROM accounts WHERE kind = ? AND space = ? AND state <> 'removing' ORDER BY id")
      .all([kind, space])
      .flatMap((x) => findRow(r, String(x['id'])) ?? [])
      // One that was begun and never connected is no place yet.
      .filter((a) => !isUnfinished(a)),
  );
/** "Your mail, sam@example.com": the owner may have two of a kind. A part of a suite goes by the name of its suite. */
export const labelOf = (store: Store, what: string, a: Account): string =>
  store.readTx((r) => {
    const name = [a, rootOf(r, a)]
      .map((x) => (stateOf(x).named === true ? x.label : stateOf(x).shown))
      .find((x) => x !== undefined);
    return `${what}, ${name ?? a.label}`;
  });
export const labelsOf = (space: string, source: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [source] },
});

/** One question for a service. It takes only what holds all of `words`. */
export interface Question {
  words: string[];
  /** Whoever fits it holds all that was asked for. */
  isWhole: boolean;
  /** Whether it also has to be of these days, of this person and of this kind. */
  isNarrow: boolean;
}
/** What is asked first, and what only when nothing came: a service knows no "some of these words". */
export function questionsOf(q: Asked): Question[] {
  const { said: words } = q;
  const isNarrow = q.from !== undefined || q.until !== undefined || q.who !== undefined || q.kinds.length > 0;
  const longest = words.toSorted((a, b) => b.length - a.length).slice(0, MOST_ALONE);
  return [
    { words, isWhole: true, isNarrow: true },
    ...(isNarrow && words.length > 0 ? [{ words, isWhole: true, isNarrow: false }] : []),
    ...(words.length < 2 ? [] : longest.map((w) => ({ words: [w], isWhole: false, isNarrow: true }))),
  ];
}
interface Given {
  hits: SourceHit[];
  truncated: boolean;
}
/** The first question that something fits; of those with one word, all of them. One after the other, as a service likes it. */
export async function asking(q: Asked, ask: (one: Question) => Promise<Given>): Promise<Given> {
  const [whole, alone] = [questionsOf(q).filter((x) => x.isWhole), questionsOf(q).filter((x) => !x.isWhole)];
  let truncated = false;
  for (const one of whole) {
    const got = await ask(one);
    if (got.hits.length > 0) return got;
    truncated ||= got.truncated;
  }
  const seen = new Map<string, SourceHit>();
  for (const one of alone) {
    const got = await ask(one);
    for (const hit of got.hits) if (!seen.has(hit.ref)) seen.set(hit.ref, hit);
    truncated ||= got.truncated;
  }
  return { hits: [...seen.values()], truncated };
}

/** An account as a place with files: what every one of them has in common. */
export function accountSource(
  p: { id: string; label: string; account: Account },
  o: Pick<FileSource, 'search'> & {
    /** Whether the part of the daemon that reads such accounts is on. */
    isOn: () => Promise<boolean>;
    check(ref: string, signal: AbortSignal): Promise<Checked | null>;
    fetch(ref: string, o: { maxBytes: number; signal: AbortSignal }): Promise<Fetched>;
  },
): FileSource {
  const { id, space } = p.account;
  const mustBeOn = async (): Promise<void> => {
    if (!(await o.isOn())) throw new XinuError('policy_blocked', 'nobody reads this account now');
  };
  return {
    ...{ id: p.id, label: p.label, space, account: id, labels: labelsOf(space, id) },
    async search(q, to) {
      // Said for each of its accounts, and none of them is passed over in silence (rule 20).
      if (!(await o.isOn())) return { hits: [], truncated: false, coverage: 'none' };
      return told(o.search(q, to));
    },
    async check(ref, signal) {
      try {
        await mustBeOn();
        return (await told(o.check(ref, signal))) ?? 'gone';
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        if (e.code === 'not_found') return 'gone';
        if (e.code === 'paused' || e.code === 'policy_blocked') return 'not_allowed';
        throw e;
      }
    },
    async fetch(ref, to) {
      await mustBeOn();
      return told(o.fetch(ref, to));
    },
  };
}
/** Whatever a service calls it: the owner has to do something before this account can be read again. */
async function told<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (needsOwner(e)) throw new XinuError('needs_sign_in', 'this account waits for the owner to sign in');
    throw e;
  }
}
