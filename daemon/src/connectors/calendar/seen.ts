import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import { readersFit } from '../../policy/readers.ts';
import { ProviderRefused } from '../shared/api-reader.ts';
import { MOST_READERS, type Seen } from './types.ts';

// Who sees a calendar beside the owner, and whether that is more than somebody has agreed to.

/** The answer of a service that lists them. A longer list than anybody reads on a card says no more than none. */
export function seenBy(others: readonly string[]): Seen {
  const readers = [...new Set(others)].sort();
  if (readers.length > MOST_READERS) return { audience: 'unknown', readers: [] };
  return { audience: readers.length === 0 ? 'own' : 'others', readers };
}
export const NOBODY_SAYS: Seen = { audience: 'unknown', readers: [] };
/** Of a calendar that somebody else has: whoever sees it is theirs to say. */
export const ofOwner = (owner: string): Seen => ({ audience: 'unknown', readers: [owner] });

const LETS_NOBODY_LOOK: ReadonlySet<string> = new Set([
  ...['more_access_needed', 'not_supported', 'admin_must_approve'],
]);
/** Whether the service said that it does not tell. One that did not answer has said nothing, and is asked again. */
export const tellsNobody = (e: unknown): boolean =>
  e instanceof ConnectionError
    ? LETS_NOBODY_LOOK.has(e.reason)
    : e instanceof ProviderRefused
      ? e.status < 500 && e.status !== 429
      : e instanceof XinuError && e.code === 'not_found';

/** Whether what is written there now would be seen by anybody whom `then` does not name. */
export const isWiderThan = (now: Seen, then: Seen): boolean =>
  now.audience !== 'own' && (now.audience !== then.audience || !readersFit(now.readers, then.readers));
