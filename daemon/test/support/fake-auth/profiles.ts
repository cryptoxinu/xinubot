import type { JsonObject } from '@xinu/proto';
import { SLACK } from '../../../src/connections/guides/slack.ts';
import { LOOPBACK_PORTS } from '../../../src/connections/oauth.ts';
import { GOOGLE } from '../../../src/connections/suites/google.ts';
import { MICROSOFT, PERSONAL_TENANT } from '../../../src/connections/suites/microsoft.ts';
import { X_SIGN_IN } from '../../../src/connectors/x/descriptor.ts';
import type { Clock } from '../../../src/ports.ts';
import type { FixtureWeb } from '../fixture-web.ts';
import { FakeAuth, type Person, type Profile } from './server.ts';

// Each says what the provider publishes about itself. Only a real account can prove that it does so (spike E5).

const HOUR = 3600;
const DAY = 24 * HOUR;

/** A program for a desktop: any port of 127.0.0.1, a secret that is none, and a refresh token that stays the same. */
export const google: Profile = {
  ...{ id: 'google', authorize: GOOGLE.authorize, token: GOOGLE.token, revoke: GOOGLE.revoke },
  ...{ issuer: GOOGLE.issuer, sendsIss: true, redirect: { hosts: ['127.0.0.1'], ports: 'any' } },
  ...{ lasts: HOUR, refresh: 'same', needsSecret: true, tellsScopes: true, endsAll: true },
  keeps: /admin_policy_enforced|org_internal|disallowed_useragent|redirect_uri_mismatch/,
  claims: ({ id, email, domain }, aud): JsonObject => ({
    ...{ iss: GOOGLE.issuer, aud, sub: id, email },
    ...(domain === undefined ? {} : { hd: domain }),
  }),
};
/** No secret, `localhost` with any port, a new refresh token each time for 90 days, and no way to end an access. */
export const microsoft: Profile = {
  ...{ id: 'microsoft', authorize: MICROSOFT.authorize, token: MICROSOFT.token },
  ...{ issuer: MICROSOFT.issuer, sendsIss: false, redirect: { hosts: ['localhost'], ports: 'any' } },
  ...{
    lasts: HOUR,
    refresh: 'new',
    refreshEnds: 90 * DAY,
    needsSecret: false,
    tellsScopes: true,
    endsAll: false,
  },
  claims({ id, email, tenant = PERSONAL_TENANT }, aud): JsonObject {
    const iss = MICROSOFT.issuer.replace('{tenantid}', tenant);
    return { iss, aud, sub: `pair-${id}`, oid: id, tid: tenant, preferred_username: email };
  },
};
/** The exact addresses of the manifest, tokens of the person inside the answer, and a refresh token that is used once. */
export const slack: Profile = {
  ...{ id: 'slack', authorize: SLACK.authorize, token: SLACK.token, revoke: SLACK.revoke, sendsIss: false },
  redirect: { hosts: ['localhost'], ports: LOOPBACK_PORTS },
  ...{ lasts: 12 * HOUR, refresh: 'rotates', refreshEnds: 30 * DAY, needsSecret: false, tellsScopes: true },
  ...{ endsAll: true, scopeParam: 'user_scope', tokensIn: 'authed_user' },
};
/** No secret, the exact addresses of the app, access for two hours, and a refresh token that is used once. */
export const x: Profile = {
  ...{ id: 'x', authorize: X_SIGN_IN.authorize, token: X_SIGN_IN.token, revoke: X_SIGN_IN.revoke },
  ...{ sendsIss: false, redirect: { hosts: ['127.0.0.1'], ports: LOOPBACK_PORTS } },
  ...{ lasts: 2 * HOUR, refresh: 'rotates', needsSecret: false, tellsScopes: true, endsAll: false },
};
/** The callback of the app, as a service of the directory has it. */
export const APP_CALLBACK = 'xinubot://signed-in';
/** Where the two servers of the directory sign people in. */
export const MCP = { open: 'https://auth.example.com', own: 'https://own.example.com' };
const atIssuer = (issuer: string) => ({
  ...{ issuer, authorize: `${issuer}/authorize`, token: `${issuer}/token`, revoke: `${issuer}/revoke` },
});
/** A server that takes new programs by itself, says who it is, and leaves the scopes out of its answer. */
export const mcpOpen: Profile = {
  ...{ id: 'mcp-open', ...atIssuer(MCP.open), sendsIss: true, redirect: { exactly: APP_CALLBACK } },
  ...{ lasts: HOUR, refresh: 'rotates', needsSecret: false, tellsScopes: false, endsAll: false },
};
/** The same, for a program that the owner enters there by hand. */
export const mcpOwnApp: Profile = { ...mcpOpen, ...atIssuer(MCP.own), id: 'mcp-own-app' };

export const PROFILES = { google, microsoft, slack, x, mcpOpen, mcpOwnApp };

export function startAuth(web: FixtureWeb, clock: Clock, profile: Profile): FakeAuth {
  const auth = new FakeAuth(web, clock, profile);
  const { issuer } = profile;
  if (issuer !== undefined && Object.values(MCP).includes(issuer)) {
    const host = new URL(issuer).host;
    web.set(`${host}/.well-known/oauth-authorization-server`, {
      type: 'application/json',
      body: JSON.stringify({
        ...{ issuer, authorization_endpoint: profile.authorize, token_endpoint: profile.token },
        code_challenge_methods_supported: ['S256'],
        ...(profile === mcpOpen ? { registration_endpoint: `${issuer}/register` } : {}),
      }),
    });
    web.set(`${host}/register`, () => {
      const id = `program-${auth.clients.size + 1}`;
      auth.clients.set(id, null);
      return { status: 201, type: 'application/json', body: JSON.stringify({ client_id: id }) };
    });
  }
  return auth;
}

/** A service that takes a key, and answers who it belongs to. */
export class FakeKeyService {
  readonly keys = new Map<string, Person>();
  down = false;
  /** Waited for before it answers. */
  before: () => Promise<void> = () => Promise.resolve();

  constructor(web: FixtureWeb) {
    web.set('key.example.com/me', async (_, r) => {
      await this.before();
      if (this.down) return { status: 503 };
      const p = this.keys.get((r.headers.authorization ?? '').replace(/^Bearer /, ''));
      const body = p === undefined ? {} : { id: p.id, email: p.email, newest: p.newest ?? 'Nothing yet' };
      return { status: p === undefined ? 401 : 200, type: 'application/json', body: JSON.stringify(body) };
    });
  }
}

/** People that nobody is. */
export const sam: Person = { id: 'person-1', email: 'sam@home.example', newest: 'Dinner on Friday' };
export const samAtWork: Person = {
  ...{ id: 'person-2', email: 'sam@firm.example', domain: 'firm.example', newest: 'Minutes of Monday' },
  tenant: '11111111-2222-4333-8444-555555555555',
};
export const alex: Person = { id: 'person-3', email: 'alex@home.example', newest: 'Tickets' };
