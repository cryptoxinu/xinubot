import { createHash, randomBytes } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { AskService, ConnectionReason, OAuthRequest, Redirect, Tokens } from './types.ts';

/** The ports on which an app waits for the answer of a consent, in the order it tries them (07, section 11). */
export const LOOPBACK_PORTS: readonly number[] = [49391, 51873, 60217];

/** A refusal of a sign-in or of a service: why, and nothing that the service said. */
export class ConnectionError extends XinuError {
  readonly reason: ConnectionReason;
  constructor(reason: ConnectionReason, details: JsonObject = {}) {
    const code = reason === 'server_unreachable' ? 'timeout' : 'conflict';
    super(code, `the connection could not be made: ${reason}`, { ...details, reason });
    this.reason = reason;
  }
}
/** Why it failed. An error of the way out, and not of the service, means that the service was not reached. */
export function reasonOf(e: unknown): ConnectionReason | null {
  if (e instanceof ConnectionError) return e.reason;
  if (e instanceof XinuError && ['timeout', 'tool_failed', 'provider_capacity', 'paused'].includes(e.code))
    return 'server_unreachable';
  return null;
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: Json | undefined): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Addresses of one provider, and which program we are there. */
export interface Client {
  id: string;
  secret?: string;
  endpoints: { authorize: string; token: string };
  issuer?: string;
}

/**
 * What a refusal means, by the words that the providers publish. The first that fits counts. A code of Microsoft stands
 * behind the error, for the error alone says only "access_denied". Only a real account can prove each of these.
 */
const REFUSALS: readonly [RegExp, ConnectionReason][] = [
  [
    /AADSTS(90094|90095|50105|53003|530\d\d|65002)|admin_policy_enforced|admin_consent|approval_required/i,
    'admin_must_approve',
  ],
  [
    /org_internal|client_user_mismatch|AADSTS(50020|700016|500011)|invalid_team_for_non_distributed_app/i,
    'setup_incomplete',
  ],
  [/access_denied|AADSTS65004|consent_declined|user_cancelled/i, 'denied_by_owner'],
  [
    /invalid_client|bad_client_secret|unauthorized_client|redirect_uri|bad_redirect_uri|disallowed_useragent|AADSTS(7000218|7000215|50011)/i,
    'client_not_accepted',
  ],
  [/invalid_scope|unsupported_response_type|unsupported_grant_type/i, 'not_supported'],
  [/temporarily_unavailable|server_error|ratelimited|internal_error|fatal_error/i, 'server_unreachable'],
];
/** What the end of an access means: the service forgot it, or the owner or an administrator took it back. */
const ENDS: readonly [RegExp, ConnectionReason][] = [
  [/AADSTS(50173|65001)|token_revoked|account_inactive|consent_required/i, 'revoked'],
  [
    /invalid_grant|interaction_required|login_required|invalid_refresh_token|token_expired|AADSTS(70008|700082|700084)/i,
    'expired',
  ],
];
const first = (list: readonly [RegExp, ConnectionReason][], said: string): ConnectionReason | null =>
  list.find(([words]) => words.test(said))?.[1] ?? null;
export const refusalOf = (said: string): ConnectionReason => first(REFUSALS, said) ?? 'client_not_accepted';

/** The words by which a service names an error, wherever this one puts them. Nothing of it is kept. */
function errorIn(status: number, body: Json): string | null {
  const o = isObject(body) ? body : {};
  if (status >= 500 || status === 429) return 'temporarily_unavailable';
  if (status < 400 && o['ok'] !== false && o['error'] === undefined) return null;
  return [text(o['error']) ?? 'server_error', text(o['error_description'])].filter(Boolean).join(' ');
}

const random = (bytes: number): string => randomBytes(bytes).toString('base64url');
export const newState = (): string => random(32);
export const newVerifier = (): string => random(48);
const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

/** Where the consent sends the owner back to. */
export function redirectAddress(q: OAuthRequest, r: Redirect): string {
  if (r.kind === 'loopback') return `http://${q.loopbackHost ?? '127.0.0.1'}:${r.port}`;
  if (q.appCallback === undefined) throw new ConnectionError('not_supported');
  return q.appCallback;
}

const OWN = [
  ...['response_type', 'client_id', 'redirect_uri', 'state', 'scope', 'resource'],
  ...['code_challenge', 'code_challenge_method'],
];
/** What `extra` of a descriptor would say in the place of the sign-in itself. */
export const takenOver = ({ extra = {}, scopeParam }: OAuthRequest): string[] =>
  Object.keys(extra).filter((k) => OWN.includes(k) || k === scopeParam);

export function consentAddress(
  c: Client,
  q: OAuthRequest,
  o: { redirect: string; state: string; verifier: string },
): string {
  const url = new URL(c.endpoints.authorize);
  const own = takenOver(q);
  const asked = {
    ...Object.fromEntries(Object.entries(q.extra ?? {}).filter(([k]) => !own.includes(k))),
    ...{ response_type: 'code', client_id: c.id, redirect_uri: o.redirect, state: o.state },
    ...{ code_challenge: challengeOf(o.verifier), code_challenge_method: 'S256' },
    ...((q.scopes ?? []).length === 0
      ? {}
      : { [q.scopeParam ?? 'scope']: (q.scopes ?? []).join(q.scopeParam === 'user_scope' ? ',' : ' ') }),
    ...(q.resource === undefined ? {} : { resource: q.resource }),
  };
  for (const [k, v] of Object.entries(asked)) url.searchParams.set(k, v);
  return url.href;
}

/** The requests to the address where codes and refresh tokens are exchanged. */
export class TokenAddress {
  readonly #ask: AskService;
  readonly #clock: Clock;

  constructor(o: { ask: AskService; clock: Clock }) {
    this.#ask = o.ask;
    this.#clock = o.clock;
  }

  async exchange(
    c: Client,
    q: OAuthRequest,
    o: { code: string; verifier: string; redirect: string },
  ): Promise<Tokens> {
    const said = await this.#post(c, q, {
      ...{ grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirect },
      code_verifier: o.verifier,
    });
    if ('error' in said)
      // A code that the service does not take any more is a sign-in that came too late.
      throw new ConnectionError(first(ENDS, said.error) ?? refusalOf(said.error));
    return said.tokens;
  }

  /** `last`: the refresh token in force, which some services answer with a new one and others leave as it is. */
  async renew(c: Client, q: OAuthRequest, last: Tokens, signal?: AbortSignal): Promise<Tokens> {
    if (last.refresh === undefined) throw new ConnectionError('expired');
    const form = { grant_type: 'refresh_token', refresh_token: last.refresh };
    const said = await this.#post(c, q, form, signal);
    if ('error' in said) throw new ConnectionError(first(ENDS, said.error) ?? refusalOf(said.error));
    const { scope = last.scope, id = last.id, refresh = last.refresh, ...rest } = said.tokens;
    return {
      ...{ ...rest, refresh },
      ...(scope === undefined ? {} : { scope }),
      ...(id === undefined ? {} : { id }),
    };
  }

  /** Whether the provider knows this registration, by what it says to a code that nobody ever gave. */
  async knows(c: Client, q: OAuthRequest, redirect: string): Promise<{ error: string }> {
    const code = 'no-code';
    const said = await this.#post(c, q, {
      ...{ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: newVerifier() },
    });
    return 'error' in said ? said : { error: '' };
  }

  async #post(
    c: Client,
    q: OAuthRequest,
    form: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{ tokens: Tokens } | { error: string }> {
    const at = this.#clock.now();
    const { status, body } = await this.#ask({
      url: c.endpoints.token,
      form: {
        ...{ ...form, client_id: c.id },
        ...(c.secret === undefined ? {} : { client_secret: c.secret }),
        ...(q.resource === undefined ? {} : { resource: q.resource }),
      },
      ...(signal === undefined ? {} : { signal }),
    });
    const error = errorIn(status, body);
    if (error !== null) return { error };
    const whole = isObject(body) ? body : {};
    const inner = q.tokensIn === undefined ? undefined : whole[q.tokensIn];
    const own = isObject(inner) ? inner : whole;
    const access = text(own['access_token']);
    if (access === undefined) return { error: 'server_error' };
    const [refresh, scope, id] = [text(own['refresh_token']), text(own['scope']), text(whole['id_token'])];
    const lasts = Number(own['expires_in']);
    const ends = Number(own['refresh_token_expires_in']);
    return {
      tokens: {
        ...{ access, at },
        ...(refresh === undefined ? {} : { refresh }),
        ...(Number.isFinite(lasts) && lasts > 0 ? { lasts: lasts * 1000 } : {}),
        ...(Number.isFinite(ends) && ends > 0 ? { ends: ends * 1000 } : {}),
        ...(scope === undefined ? {} : { scope }),
        ...(id === undefined ? {} : { id }),
      },
    };
  }
}

/** Scopes as the service wrote them; null when it left them out. */
export const scopesIn = (t: Tokens | undefined): string[] | null =>
  t?.scope === undefined ? null : t.scope.split(/[\s,]+/).filter(Boolean);

/** Where an issuer may say how people sign in: by RFC 8414, and by OpenID in both ways of writing a tenant. */
export function issuerPlaces(issuer: string): string[] {
  const { origin, pathname } = new URL(issuer);
  const path = pathname.replace(/\/$/, '');
  return [
    `${origin}/.well-known/oauth-authorization-server${path}`,
    `${origin}/.well-known/openid-configuration${path}`,
    ...(path === '' ? [] : [`${origin}${path}/.well-known/openid-configuration`]),
  ];
}
/** Addresses from the metadata of an issuer that was pinned before (RFC 8414). Another issuer in them is refused. */
export async function discover(
  ask: AskService,
  issuer: string,
): Promise<{ authorize: string; token: string; register?: string }> {
  for (const url of issuerPlaces(issuer)) {
    const { status, body } = await ask({ url });
    if (status >= 500) throw new ConnectionError('server_unreachable');
    if (status !== 200 || !isObject(body)) continue;
    if (body['issuer'] !== issuer) throw new ConnectionError('issuer_changed');
    const [authorize, token] = [text(body['authorization_endpoint']), text(body['token_endpoint'])];
    const methods = body['code_challenge_methods_supported'];
    const s256 = Array.isArray(methods) && methods.includes('S256');
    if (!isSecure(authorize) || !isSecure(token) || !s256) throw new ConnectionError('not_supported');
    const register = text(body['registration_endpoint']);
    return { authorize, token, ...(isSecure(register) ? { register } : {}) };
  }
  throw new ConnectionError('not_supported');
}
/** One tenant of a provider has an issuer of its own, which the pinned one names as `{tenantid}`. */
export function isIssuer(pinned: string, given: string): boolean {
  const [before, after] = pinned.split('{tenantid}');
  if (after === undefined) return given === pinned;
  const tenant = given.slice(before?.length, given.length - after.length);
  return given === pinned.replace('{tenantid}', tenant) && /^[0-9a-f-]{36}$/.test(tenant);
}
const isSecure = (v: string | undefined): v is string => URL.parse(v ?? '')?.protocol === 'https:';

/** Enters this program at a server that takes new ones by itself (RFC 7591). */
export async function register(
  ask: AskService,
  address: string,
  redirects: string[],
): Promise<Record<string, string>> {
  const { status, body } = await ask({
    url: address,
    json: {
      ...{ client_name: 'Xinu Bot', redirect_uris: redirects, token_endpoint_auth_method: 'none' },
      ...{ grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] },
    },
  });
  const id = isObject(body) ? text(body['client_id']) : undefined;
  if (status >= 500) throw new ConnectionError('server_unreachable');
  if (status >= 400 || id === undefined) throw new ConnectionError('client_not_accepted');
  const secret = isObject(body) ? text(body['client_secret']) : undefined;
  return { client_id: id, ...(secret === undefined ? {} : { client_secret: secret }) };
}
