import type { JsonObject } from '@xinu/proto';
import { LOOPBACK_PORTS } from '../../src/connections/oauth.ts';
import type { FakeServer } from '../fakes/mcp-server.ts';
import { mcpOpen } from './fake-auth/profiles.ts';
import { FakeAuth, type Profile } from './fake-auth/server.ts';
import type { Answer } from './fixture-web.ts';
import type { McpTest } from './mcp-start.ts';

const json = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});

export interface Desk {
  auth: FakeAuth;
  /** What the two documents say. A test changes them, as somebody at the server can. */
  resource: JsonObject;
  metadata: JsonObject;
  /** The programs that were registered there by themselves. */
  registered: JsonObject[];
}

/** Whoever signs people in for this server, with both documents that say so. The server takes tokens of nobody else. */
export function signInAt(
  x: McpTest,
  s: FakeServer,
  o: { host?: string; registers?: boolean; saysIss?: boolean; more?: Partial<Profile> } = {},
): Desk {
  const { host = 'auth.example.com', registers = true, saysIss = true, more = {} } = o;
  const issuer = `https://${host}`;
  const profile: Profile = {
    ...{ ...mcpOpen, id: `desk-${host}`, issuer, sendsIss: saysIss },
    ...{ authorize: `${issuer}/authorize`, token: `${issuer}/token`, revoke: `${issuer}/revoke` },
    ...{ redirect: { hosts: ['127.0.0.1'], ports: LOOPBACK_PORTS }, ...more },
  };
  const desk: Desk = {
    auth: new FakeAuth(x.web, x.clock, profile),
    resource: {
      ...{ resource: s.url, authorization_servers: [issuer] },
      // Who is named in the answer has to be asked for, so a desk that names people says that one can.
      scopes_supported: ['tasks.read', ...(more.claims === undefined ? [] : ['openid'])],
    },
    metadata: {
      ...{ issuer, authorization_endpoint: profile.authorize, token_endpoint: profile.token },
      ...{ revocation_endpoint: `${issuer}/revoke`, code_challenge_methods_supported: ['S256'] },
      ...(saysIss ? { authorization_response_iss_parameter_supported: true } : {}),
      ...(registers ? { registration_endpoint: `${issuer}/register` } : {}),
    },
    registered: [],
  };
  const path = new URL(s.url).pathname;
  x.web.set(`${s.host}/.well-known/oauth-protected-resource${path}`, () => json(desk.resource));
  x.web.set(`${host}/.well-known/oauth-authorization-server`, () => json(desk.metadata));
  x.web.set(`${host}/register`, (_, a) => {
    desk.registered.push(JSON.parse(a.body) as JsonObject);
    const id = `program-${String(desk.auth.clients.size + 1)}`;
    desk.auth.clients.set(id, null);
    return json({ client_id: id }, 201);
  });
  s.instead = (_, a) => {
    const given = (a.headers.authorization ?? '').replace(/^Bearer /, '');
    const grant = desk.auth.grants.find((g) => g.access.has(given));
    const isGood = grant?.alive === true && (grant.access.get(given) ?? 0) > x.clock.now();
    return isGood ? null : { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token"' } };
  };
  return desk;
}
/** An id token that says who signed in, for a desk that gives one. */
export const named = (host = 'auth.example.com'): Partial<Profile> => ({
  claims: ({ id, email }, aud): JsonObject => ({ iss: `https://${host}`, aud, sub: id, email }),
});
/** The token of one message, as the server got it. */
export const tokensOf = (s: FakeServer): string[] =>
  s.messages.map((m) => (m.headers.authorization ?? '').replace(/^Bearer /, ''));
