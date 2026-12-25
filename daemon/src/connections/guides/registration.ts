import {
  type Client,
  ConnectionError,
  LOOPBACK_PORTS,
  type TokenAddress,
  redirectAddress,
} from '../oauth.ts';
import type { OAuthRequest } from '../types.ts';

/**
 * Asks a provider about a registration without any account: it is sent a code that nobody was given. Whoever the
 * provider does not know is refused for that, and whoever it knows is refused for the code. `wrong` has a sentence for
 * each refusal that is about the registration.
 */
export async function tryRegistration(
  at: TokenAddress,
  q: OAuthRequest,
  entered: Readonly<Record<string, string>>,
  wrong: readonly (readonly [RegExp, string])[],
): Promise<string | null> {
  const { client_id: id = '', client_secret: secret } = entered;
  if (q.endpoints === undefined) return null;
  const client: Client = { id, endpoints: q.endpoints, ...(secret === undefined ? {} : { secret }) };
  const port = LOOPBACK_PORTS[0] ?? 0;
  const { error } = await at.knows(client, q, redirectAddress(q, { kind: 'loopback', port }));
  if (/temporarily_unavailable|server_error/.test(error)) throw new ConnectionError('server_unreachable');
  return wrong.find(([words]) => words.test(error))?.[1] ?? null;
}
