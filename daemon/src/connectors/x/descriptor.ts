import { tryRegistration } from '../../connections/guides/registration.ts';
import { ConnectionError, LOOPBACK_PORTS } from '../../connections/oauth.ts';
import type {
  Account,
  AskService,
  ConnectionDescriptor,
  Credentials,
  OAuthRequest,
  SetupGuide,
  Use,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Going, XApi, XPerson } from './api.ts';
import { X, whoIn, whoOf } from './index.ts';
import { askToLook } from './looked.ts';
import { XRefused } from './refusals.ts';

/** The addresses that X publishes for its sign-in. */
export const X_SIGN_IN = {
  authorize: 'https://x.com/i/oauth2/authorize',
  token: 'https://api.x.com/2/oauth2/token',
  revoke: 'https://api.x.com/2/oauth2/revoke',
} as const;
export const X_READS = ['tweet.read', 'users.read', 'offline.access'];
export const X_WRITES = ['tweet.write', 'media'];

const CONSOLE = 'https://console.x.com';
/** Said once each, before the owner signs in, and nowhere again. */
export const X_COSTS =
  'X charges for each use: about 4 dollars in a busy month, and 20 cents for a post with a link. You buy the credit at X and can set a limit there.';
export const X_SUSPENDS =
  'X may suspend an account whose website is worked by a program; this connection uses the way that X offers.';

/** A program without a secret. The right to write is asked for when the first post is to go, and not before. */
export const xRequest = (use: Use): OAuthRequest => ({
  endpoints: { authorize: X_SIGN_IN.authorize, token: X_SIGN_IN.token },
  scopes: use === 'read_write' ? [...X_READS, ...X_WRITES] : [...X_READS],
  loopbackHost: '127.0.0.1',
  client: { kind: 'own_app' },
});

/** One app for one account, registered by that account: only then X counts what it reads there as the owner's own. */
export const xGuide: SetupGuide = {
  ...{ id: X, name: 'X', ownedBy: 'personal_account', serves: 'one_account', minutes: 10 },
  place: 'X’s developer console',
  steps: [
    {
      kind: 'open',
      url: CONSOLE,
      say: 'You see a page to sign in. Use the X account that Xinu Bot shall read, as X charges far less for your own posts then, and accept the agreement.',
    },
    {
      kind: 'open',
      say: 'You see your console. Buy credit and set a spending limit under “Billing”. If a browser post is uncertain, checking ten posts per account can cost up to 5 cents times the number of accounts checked, or 15 cents total for three at the standard price.',
    },
    {
      kind: 'open',
      say: 'You see a list of apps, and it may be empty. Make a new one and call it Xinu Bot.',
    },
    {
      kind: 'open',
      say: 'You see the settings of your new app. Under “User authentication” choose “Native App”, and let it read and write.',
    },
    ...LOOPBACK_PORTS.map((port, i) => ({
      ...{ kind: 'copy' as const, value: `http://127.0.0.1:${port}` },
      say:
        i === 0
          ? 'In the same form you see “Callback URI”. Paste this address there.'
          : 'Add one more “Callback URI” and paste this address into it.',
    })),
    {
      ...{ kind: 'enter', entry: 'client_id', secret: false },
      say: 'Save the form. You see “Client ID”. Copy it and paste it here. The secret beside it is not needed.',
    },
    {
      ...{ kind: 'check', run: 'registration' },
      say: 'That was all. Press “Check”, and Xinu Bot asks X whether it knows the ID.',
    },
  ],
  check(entered, at) {
    if (!/^[\w-]{20,64}$/.test(entered['client_id'] ?? ''))
      return Promise.resolve(
        'This is something else. The “Client ID” is one row of letters and digits, without blanks.',
      );
    return tryRegistration(at, xRequest('read'), entered, [
      [
        /unauthorized_client|invalid_client/,
        'X does not know this ID as a “Native App”. Look at the type of the app there, and copy its “Client ID” again.',
      ],
    ]);
  },
};

/** What stands between the owner and this account, as Connections calls it. */
function failed(e: unknown): unknown {
  // Without credit X answers nobody, and only the owner can change that at X.
  if (e instanceof XRefused) {
    return new ConnectionError(e.why === 'wait' ? 'server_unreachable' : 'setup_incomplete');
  }
  if (!(e instanceof XinuError)) return e;
  if (e.code === 'price_unknown') return new ConnectionError('setup_incomplete');
  return e.code === 'provider_error' ? new ConnectionError('server_unreachable') : e;
}

/** The owner's own account at X. It is off until the owner signs in, and reads until they let it write. */
export function xDescriptor(p: {
  api: () => XApi;
  ask: () => AskService;
  /** Under what the look at who signs in counts. */
  payer: (a: Account) => Going | null;
}): ConnectionDescriptor {
  // X bills each look at who is signed in, so one sign-in asks once.
  const asked = new WeakMap<Credentials, Promise<XPerson>>();
  const who = (a: Account, c: Credentials): Promise<XPerson> => {
    const known = asked.get(c);
    if (known !== undefined) return known;
    const now = p
      .api()
      .who(c, p.payer(a))
      .catch((e: unknown) => {
        throw failed(e);
      });
    asked.set(c, now);
    return now;
  };
  return {
    ...{ id: X, name: 'X', aliases: ['twitter', 'x.com', 'tweet'], group: 'other', accountKind: X },
    ...{ route: 'built_in', signIn: 'oauth', redirect: 'loopback', registration: X },
    can: {
      reads: ['your posts, and the posts that name you'],
      asks: ['posts, answers, corrects or takes back a post'],
    },
    note: `${X_COSTS} ${X_SUSPENDS}`,
    removeBy:
      'open x.com, then Settings, Security and account access, Apps and sessions, and remove Xinu Bot.',
    ...{ isWrittenOnlyIfAllowed: true, isUntried: true },
    oauth: (_a, use) => xRequest(use),
    granted(_a, _c, scopes, use) {
      if (scopes === null) return Promise.resolve(use === 'read' ? 'yes' : 'unknown');
      const needs = use === 'read_write' ? [...X_READS, ...X_WRITES] : X_READS;
      const has = (s: string): boolean =>
        scopes.includes(s) || (s === 'media' && scopes.includes('media.write'));
      return Promise.resolve(needs.every(has) ? 'yes' : 'no');
    },
    async identity(a, c) {
      const me = await who(a, c);
      return { service: X, principal: me.id, shown: `@${me.handle}` };
    },
    async proof(a, c) {
      const known = whoOf(a);
      // Asked again about an account that works: a token of it proves that, and X bills nothing for one.
      if (!asked.has(c) && known !== null) {
        await c.token();
        return { account: `@${known.handle}`, item: 'You are signed in' };
      }
      const me = await who(a, c);
      return {
        ...{ account: `@${me.handle}`, item: me.name === '' ? 'You are signed in' : me.name },
        keep: (t) => {
          const now = whoIn({ id: me.id, handle: me.handle, ownApp: false });
          t.prepare("UPDATE accounts SET config = json_set(config, '$.x', json(?)) WHERE id = ?").run([
            ...[JSON.stringify(now), a.id],
          ]);
          if (known?.id !== me.id) askToLook(t);
        },
      };
    },
    /** A token that can still be had is all that is looked at: any reading request would cost money each time. */
    async health(_a: Account, c: Credentials) {
      await c.token();
      return null;
    },
    async revoke(_a, c, registration) {
      const token = c.refresh() ?? (await c.token());
      const client = registration?.['client_id'];
      const { status } = await p.ask()({
        url: X_SIGN_IN.revoke,
        form: { token, ...(client === undefined ? {} : { client_id: client }) },
      });
      if (status !== 200 && status !== 400) throw new ConnectionError('server_unreachable');
    },
  };
}
