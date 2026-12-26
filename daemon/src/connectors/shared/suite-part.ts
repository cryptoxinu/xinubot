import { ConnectionError, reasonOf } from '../../connections/oauth.ts';
import type {
  Allowed,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Use,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { ProviderRefused } from './api-reader.ts';

/** A part of a suite: what it asks for, and what of that is enough. */
export interface PartOf {
  id: string;
  name: string;
  suite: string;
  /** What is asked for, for each use. The second is asked for with the first change and never before it. */
  scopes: Readonly<Record<Use, readonly string[]>>;
  /** Each row: any of these is enough. */
  enough: Readonly<Record<Use, readonly (readonly string[])[]>>;
}

const MICROSOFT = 'https://graph.microsoft.com/';
/** Microsoft names what it gave without its address, and in letters of its own choice. Google names it in full. */
function plainScope(s: string): string {
  const small = s.toLowerCase();
  if (small.startsWith(MICROSOFT)) return small.slice(MICROSOFT.length);
  return s.startsWith('https://www.googleapis.com/') ? s : small;
}

/** What stands between this account and being read, as Connections calls it. */
export const failed = (e: unknown): unknown =>
  // A service that is busy or broken lets nobody in for now; that is no fault of the owner's sign-in.
  e instanceof ProviderRefused ||
  (e instanceof XinuError && ['provider_error', 'policy_blocked'].includes(e.code))
    ? new ConnectionError('server_unreachable')
    : e;

/** Why it does not work, by one look at it. */
export async function healthOf(look: () => Promise<unknown>): Promise<ConnectionReason | null> {
  try {
    await look();
    return null;
  } catch (e) {
    const met = failed(e);
    if (met instanceof ConnectionError) return met.reason;
    throw met;
  }
}

/** `look`: the least that can only be read when reading was allowed. */
export function suitePart(
  of: PartOf,
  look: (c: Credentials) => Promise<unknown>,
): Pick<ConnectionDescriptor, 'id' | 'name' | 'suite' | 'signIn' | 'oauth' | 'granted'> {
  const canRead = async (c: Credentials): Promise<Allowed> => {
    try {
      await look(c);
      return 'yes';
    } catch (e) {
      const reason = reasonOf(failed(e));
      return reason === 'more_access_needed' || reason === 'admin_must_approve' ? 'no' : 'unknown';
    }
  };
  return {
    ...{ id: of.id, name: of.name, suite: of.suite, signIn: 'oauth' },
    oauth: (_a, use) => ({ scopes: [...of.scopes[use]] }),
    async granted(_a, c, scopes, use) {
      // Writing is never guessed: the service has to say it.
      if (scopes === null) return use === 'read' ? canRead(c) : 'unknown';
      const given = scopes.map(plainScope);
      return of.enough[use].every((any) => any.some((s) => given.includes(s))) ? 'yes' : 'no';
    },
  };
}
