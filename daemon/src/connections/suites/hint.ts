import { stateOf } from '../rows.ts';
import type { Account, OAuthRequest } from '../types.ts';

/** A repair names its account, so that the page of the provider offers that one first. A first sign-in leaves it open. */
export function hinted(q: OAuthRequest, a: Account): OAuthRequest {
  const { inForce, shown } = stateOf(a);
  return inForce === 0 || shown === undefined ? q : { ...q, extra: { ...q.extra, login_hint: shown } };
}
