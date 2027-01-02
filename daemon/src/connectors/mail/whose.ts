import { changeRow, findRow, signInOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sameHandle } from '../../voices/addresses.ts';
import { type MailConnector, configOf, ownIn } from './index.ts';
import { endSwitches } from './switches.ts';
import type { Profile } from './types.ts';

// Whose mailbox an account is. What the owner has switched on for one address is never taken over by another one.

export interface WhoseParts {
  clock: Clock;
  store: () => Store;
}
/** Somebody can sign in while the service is asked, and then it is asked again. Nobody does that so often. */
const MOST_TRIES = 5;

/** Asks the service whose mailbox it is, and notes it for the sign-in that is in force. */
export async function readAddress(
  p: WhoseParts & { mail: MailConnector },
  { id }: Account,
  signal?: AbortSignal,
): Promise<void> {
  const now = () =>
    p.store().readTx((r) => {
      const a = findRow(r, id);
      return a === null || a.state === 'removing' ? null : { a, signIn: signInOf(r, a) };
    });
  for (let n = 1; n <= MOST_TRIES; n += 1) {
    const begun = now();
    if (begun === null) return;
    try {
      const profile = await p.mail.at(begun.a, (b, c) => b.profile(c), {
        signIn: begun.signIn,
        ...(signal === undefined ? {} : { signal }),
      });
      if (noteAddress(p, id, profile, begun.signIn)) return;
    } catch (e) {
      // What went wrong under a sign-in that is over by now says nothing of the next one.
      if (signal?.aborted === true || n === MOST_TRIES || now()?.signIn === begun.signIn) throw e;
    }
  }
}

/**
 * Notes what the service has said of an account to the credentials of `signIn`, whoever asked it. False when that sign-in is
 * over: then it says nothing of the one in force, and counts for nothing.
 *
 * With another address both switches end, as the owner has signed them for the one of before. That one stays known through
 * each sign-in and each restore until the next is read, so that the two are compared.
 */
export function noteAddress(p: WhoseParts, id: string, profile: Profile, signIn: string): boolean {
  return p.store().tx((t) => {
    const now = findRow(t, id);
    if (now === null || now.state === 'removing') return true;
    if (signInOf(t, now) !== signIn) return false;
    const config = { ...ownIn(profile), readUnder: signIn };
    const { address, ownAddresses, name, readUnder } = configOf(now);
    if (JSON.stringify(config) === JSON.stringify({ address, ownAddresses, name, readUnder })) return true;
    changeRow(t, p.clock, id, { config });
    if (address !== undefined && address !== '' && !sameHandle(address, config.address))
      endSwitches(t, now, 'address');
    return true;
  });
}
