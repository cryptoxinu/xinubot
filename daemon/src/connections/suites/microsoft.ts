import { ConnectionError } from '../oauth.ts';
import type { OAuthRequest, Suite } from '../types.ts';
import { hinted } from './hint.ts';

/** `common`: accounts of any organisation and personal ones, as one registration may serve both. */
export const MICROSOFT = {
  issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
  authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
  token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
} as const;
/** The tenant in which every personal account is. */
export const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
/** A refresh token lasts so long, and each renewal gives a new one. */
const LASTS_DAYS = 90;

export const microsoftRequest: OAuthRequest = {
  issuer: MICROSOFT.issuer,
  endpoints: { authorize: MICROSOFT.authorize, token: MICROSOFT.token },
  scopes: ['openid', 'profile', 'email', 'offline_access'],
  // Else it answers for whoever the browser is signed in as, and asks nobody.
  extra: { prompt: 'select_account' },
  // The page where a program is entered takes this name only, and then any port of it.
  loopbackHost: 'localhost',
  client: { kind: 'own_app' },
};

/** Microsoft 365 and personal Microsoft accounts. Microsoft has no address at which a program could end its access. */
export const microsoftSuite = (): Suite => ({
  id: 'microsoft',
  name: 'Microsoft 365',
  aliases: ['outlook', 'office 365', 'exchange', 'onedrive', 'hotmail', 'microsoft'],
  registration: 'microsoft',
  redirect: 'loopback',
  signInLasts: { days: LASTS_DAYS, counted: 'from_last_renewal' },
  removeBy:
    'open myapps.microsoft.com for a work account, or account.live.com/consent/Manage for a personal one, and remove Xinu Bot.',
  workNote: 'For a work account your administrator will probably have to allow this first.',
  oauth: (a) => hinted(microsoftRequest, a),
  identity(_a, c) {
    const { tid, oid, sub, preferred_username: name, email } = c.claims() ?? {};
    const principal = oid ?? sub;
    const shown = name ?? email;
    if (typeof tid !== 'string' || typeof principal !== 'string' || typeof shown !== 'string')
      return Promise.reject(new ConnectionError('not_supported'));
    return Promise.resolve({
      ...{ service: 'microsoft', tenant: tid, principal, shown },
      managed: tid !== PERSONAL_TENANT,
    });
  },
});
