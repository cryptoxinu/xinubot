import { ConnectionError } from '../oauth.ts';
import type { AskService, OAuthRequest, Suite } from '../types.ts';
import { hinted } from './hint.ts';

/** The addresses that Google publishes at `accounts.google.com/.well-known/openid-configuration`. */
export const GOOGLE = {
  issuer: 'https://accounts.google.com',
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
} as const;

/**
 * An installed program cannot ask for a little more: it asks for everything again. `consent` makes Google hand out a
 * refresh token each time, and the owner can untick single boxes. `select_account` makes it ask which account it is,
 * though the browser may be signed in with one.
 */
export const googleRequest: OAuthRequest = {
  issuer: GOOGLE.issuer,
  issAdvertised: true,
  issuerInToken: 'accounts.google.com',
  endpoints: { authorize: GOOGLE.authorize, token: GOOGLE.token },
  scopes: ['openid', 'email'],
  extra: { access_type: 'offline', prompt: 'consent select_account' },
  loopbackHost: '127.0.0.1',
  client: { kind: 'own_app' },
};

/** Google as one entry for mail, calendar and what else is built. The lane with its first part registers it. */
export const googleSuite = (ask: () => AskService): Suite => ({
  id: 'google',
  name: 'Google',
  aliases: ['gmail', 'google mail', 'google calendar', 'google drive'],
  registration: 'google',
  redirect: 'loopback',
  removeBy: 'open myaccount.google.com, then Security, then your connections, and choose Xinu Bot.',
  note: 'Google will warn that it has not checked this app. That is expected, because the app is your own. Press “Advanced”, then “Go to Xinu Bot”.',
  oauth: (a) => hinted(googleRequest, a),
  identity(_a, c) {
    const { sub, email, hd } = c.claims() ?? {};
    if (typeof sub !== 'string' || typeof email !== 'string')
      return Promise.reject(new ConnectionError('not_supported'));
    // `hd` is there for an account of an organisation, and only then.
    const managed = typeof hd === 'string';
    return Promise.resolve({
      ...{ service: 'google', principal: sub, shown: email, managed },
      ...(managed ? { organisation: hd } : {}),
    });
  },
  /** It ends every access that this program has to the account, so the worker asks first whether another row needs it. */
  async revoke(_a, c) {
    const token = c.refresh() ?? (await c.token());
    const { status } = await ask()({ url: GOOGLE.revoke, form: { token } });
    // A refresh token that Google does not know any more is one that has ended. An access token may only be too old.
    if (status !== 200 && status !== 400) throw new ConnectionError('server_unreachable');
  },
});
