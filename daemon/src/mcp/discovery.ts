import type { Json, JsonObject } from '@xinu/proto';
import { issuerPlaces } from '../connections/oauth.ts';
import { XinuError } from '../errors.ts';
import type { Http } from '../web/http.ts';
import type { RemoteServer } from './config.ts';

/** What the metadata of a server says of its sign-in. The owner sees the issuer, and it is pinned (rule 16). */
export interface SignInFacts {
  issuer: string;
  /** What a token is made for: the address of the server, or the part of it that the server names. */
  resource: string;
  scopes: string[];
  /** The issuer says that it names itself in each answer. */
  issAdvertised: boolean;
  /** How Xinu Bot becomes known to it: by itself, or as an app that the owner enters there, with or without a secret. */
  registration: 'metadata_document' | 'dynamic' | 'own_app' | 'own_app_secret';
  /** Of `metadata_document`: the address of our own document, under which it knows this program (L36 rule 37). */
  document?: string;
  /** Our list records the document, and this build has none, so this program registers in its place (L36 rule 37). */
  insteadOfDocument?: true;
  /** Where an access is ended, when the issuer has such an address. */
  revocation?: string;
}

const MAX_BYTES = 256 * 1024;
const TOTAL_MS = 15_000;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const texts = (v: Json | undefined): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

export interface DiscoveryParts {
  http: Http;
  server: string;
  signal: AbortSignal;
  /** The address of our own document, when there is one. */
  document?: string | null;
  /** The way that our own list records for this service. It stays, whatever else the service offers by now. */
  recorded?: 'metadata_document' | 'dynamic' | 'own_app';
}
/** The facts, and which ways it offers for a program to become known there. */
export interface Published {
  facts: SignInFacts;
  takesDocument: boolean;
  registers: boolean;
}

/**
 * Reads the public metadata of a server and of whoever signs people in for it. It sends no token, starts nothing and
 * asks the server itself for nothing else. Null for a server that publishes none: then it wants no sign-in, or a key.
 */
export async function published(
  d: Pick<RemoteServer, 'url' | 'urlSecretKeys' | 'oauth'>,
  p: DiscoveryParts,
  /** The address that a refusal of the server named. It counts only on the server's own origin. */
  named: string | null = null,
): Promise<Published | null> {
  // What stands in the query for a value of the owner is no part of what a token is made for.
  const url = new URL(d.urlSecretKeys === undefined ? d.url : d.url.replace(/\?.*$/, ''));
  const own = d.oauth?.issuer;
  // An owner who names the issuer has said that there is a sign-in, also when the server publishes nothing of it.
  const found =
    (await resourceMetadata(url, p, named)) ??
    (own === undefined ? null : { resource: url.href, issuers: [own], scopes: [] });
  if (found === null) return null;
  const { resource, issuers, scopes } = found;
  const issuer = d.oauth?.issuer ?? issuers[0];
  if (issuer === undefined || !issuers.includes(issuer))
    throw changed('the server does not name the place where you sign in');
  const as = await issuerMetadata(issuer, p);
  if (!texts(as['code_challenge_methods_supported']).includes('S256'))
    throw new XinuError('unsupported', 'the sign-in of this server is not protected against a stolen code', {
      reason: 'not_supported',
    });
  const revocation = as['revocation_endpoint'];
  const canEnd = typeof revocation === 'string' && URL.parse(revocation)?.protocol === 'https:';
  const takesDocument = as['client_id_metadata_document_supported'] === true;
  const registers = typeof as['registration_endpoint'] === 'string';
  const ownApp = wantsSecret(as) ? 'own_app_secret' : 'own_app';
  const document = takesDocument ? (p.document ?? undefined) : undefined;
  const registration =
    d.oauth?.clientId !== undefined || p.recorded === 'own_app'
      ? ownApp
      : document !== undefined && p.recorded !== 'dynamic'
        ? 'metadata_document'
        : registers
          ? 'dynamic'
          : ownApp;
  const isInstead = p.recorded === 'metadata_document' && takesDocument && registration === 'dynamic';
  return {
    ...{ takesDocument, registers },
    facts: {
      ...(canEnd ? { revocation } : {}),
      ...{ issuer, resource, scopes: d.oauth?.scopes ?? scopes },
      issAdvertised: as['authorization_response_iss_parameter_supported'] === true,
      registration,
      ...(document === undefined || registration !== 'metadata_document' ? {} : { document }),
      ...(isInstead ? { insteadOfDocument: true } : {}),
    },
  };
}
/** The facts alone. */
export async function discover(
  d: Pick<RemoteServer, 'url' | 'urlSecretKeys' | 'oauth'>,
  p: DiscoveryParts,
  named: string | null = null,
): Promise<SignInFacts | null> {
  return (await published(d, p, named))?.facts ?? null;
}
/** It says how a program proves who it is, and "not at all" is not among it. */
function wantsSecret(as: JsonObject): boolean {
  const methods = texts(as['token_endpoint_auth_methods_supported']);
  return methods.length > 0 && !methods.includes('none');
}

const changed = (why: string): XinuError =>
  new XinuError('policy_blocked', why, { reason: 'issuer_changed' });

async function resourceMetadata(
  url: URL,
  p: DiscoveryParts,
  named: string | null,
): Promise<{ resource: string; issuers: string[]; scopes: string[] } | null> {
  const known = '/.well-known/oauth-protected-resource';
  const path = url.pathname === '/' ? '' : url.pathname;
  const at = URL.parse(named ?? '');
  const places = [
    ...(at !== null && at.origin === url.origin ? [at.href] : []),
    ...(path === '' ? [] : [`${url.origin}${known}${path}`]),
    `${url.origin}${known}`,
  ];
  for (const place of new Set(places)) {
    const doc = await jsonAt(place, p);
    if (doc === null) continue;
    const { resource } = doc;
    if (typeof resource !== 'string' || !covers(resource, url))
      throw changed('the server publishes the sign-in of another address');
    const issuers = texts(doc['authorization_servers']).filter((i) => URL.parse(i)?.protocol === 'https:');
    if (issuers.length === 0) return null;
    return { resource, issuers, scopes: texts(doc['scopes_supported']) };
  }
  return null;
}

/** Whether what a token is made for is this server, or a part of the same origin above it. */
function covers(resource: string, url: URL): boolean {
  const r = URL.parse(resource);
  if (r === null || r.origin !== url.origin || r.hash !== '') return false;
  const above = r.pathname.replace(/\/$/, '');
  return url.pathname === above || url.pathname.startsWith(`${above}/`);
}

/** In the places where the sign-in looks as well. The document has to name exactly the issuer that was asked for. */
async function issuerMetadata(issuer: string, p: DiscoveryParts): Promise<JsonObject> {
  for (const place of issuerPlaces(issuer)) {
    const doc = await jsonAt(place, p);
    if (doc === null) continue;
    if (doc['issuer'] !== issuer) throw changed('the place where you sign in calls itself something else');
    return doc;
  }
  throw new XinuError('tool_failed', 'the place where you sign in does not say how', {
    reason: 'server_unreachable',
  });
}

/** Null when there is no such document. */
async function jsonAt(place: string, { http, server, signal }: DiscoveryParts): Promise<JsonObject | null> {
  const got = await http.ask({
    ...{ url: new URL(place), headers: { accept: 'application/json' }, signal },
    ...{ totalMs: TOTAL_MS, maxBytes: MAX_BYTES, asker: { credentialId: `mcp:${server}` } },
    wants: (status) => status === 200,
  });
  if (got.status >= 500)
    throw new XinuError('tool_failed', 'the server does not answer', { reason: 'server_unreachable' });
  if (got.status !== 200) return null;
  try {
    const doc = JSON.parse(got.body.toString('utf8')) as unknown;
    return isObject(doc) ? doc : null;
  } catch {
    return null;
  }
}
