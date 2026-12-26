import type { Account, Credentials } from '../../connections/types.ts';
import { parseHandle } from '../shared/handles.ts';
import { type MailConnector, type Under, ownOf } from './index.ts';
import { readersOf } from './message.ts';
import { YEAR_MS } from './own-last.ts';
import type { MailBackend } from './types.ts';

/** So many of the newest mails to one of them are looked at for one that went to all. */
const MOST_LOOKED = 40;
/** Beyond this it makes no difference which of two is used more. */
const MOST_COUNTED = 5000;

/**
 * The account from which a new mail goes out when nobody has named one (rule 18): the one from which the owner last wrote to
 * all of these people; else the one that has the newest mail of one of them; else the one they write from most. It is code
 * that picks, from headers alone, and nobody is asked. One that does not answer now cannot be the one that is found.
 */
export async function pickAccount(
  mail: MailConnector,
  accounts: readonly Account[],
  to: readonly string[],
  o: { now: number } & Under,
): Promise<Account | null> {
  const [first, ...more] = accounts;
  if (first === undefined || more.length === 0) return first ?? null;
  const since = o.now - YEAR_MS;
  const handles = to.flatMap((h) => parseHandle('email', h)?.value ?? []);
  /** The account with the highest number, or null when all have none. */
  const highest = async (
    of: (a: Account, b: MailBackend, c: Credentials) => Promise<number>,
  ): Promise<Account | null> => {
    const all = await Promise.all(
      accounts.map(async (a) => ({ a, n: await mail.at(a, (b, c) => of(a, b, c), o).catch(() => 0) })),
    );
    const [best] = all.filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
    return best?.a ?? null;
  };
  const [one] = handles;
  if (one !== undefined) {
    const wrote = await highest(async (a, b, c) => {
      const others = handles.filter((h) => !ownOf(a).includes(h));
      const sent = await b.sentTo(c, one, since, MOST_LOOKED);
      const toAll = sent.find((h) => {
        const readers = new Set(readersOf(h).map((x) => x.value));
        return h.sent && others.every((x) => readers.has(x));
      });
      return toAll?.date ?? 0;
    });
    if (wrote !== null) return wrote;
    const got = await highest(async (_, b, c) => {
      let at = 0;
      for (const h of handles) at = Math.max(at, (await b.newestFrom(c, h, since))?.date ?? 0);
      return at;
    });
    if (got !== null) return got;
  }
  return (await highest((_, b, c) => b.sentCount(c, since, MOST_COUNTED))) ?? first;
}
