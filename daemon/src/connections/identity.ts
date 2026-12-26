import { createHmac } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import { type Reader, meta } from '../engine/rows.ts';
import type { Identity } from './types.ts';

const SHOWN = 120;

/** What `accounts.identity_key` holds: a digest under the key of this installation, so that no two share one. */
export function identityKey(r: Reader, i: Pick<Identity, 'service' | 'tenant' | 'principal'>): string {
  const key = meta(r, 'digest_key') ?? '';
  const text = JSON.stringify([i.service, i.tenant ?? null, i.principal]);
  return createHmac('sha256', key).update(text).digest('hex');
}

/** A text of the service as the owner sees it: one line of plain characters. */
export function plain(text: string, most = SHOWN): string {
  const line = text
    .normalize('NFC')
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();
  const letters = [...line];
  return letters.length <= most ? line : `${letters.slice(0, most - 1).join('')}…`;
}

/**
 * The claims of an id token. It came over TLS from the token address itself, which is what vouches for it (OpenID
 * Connect Core, 3.1.3.7), so its signature is not checked again. A token that is none answers null.
 */
export function claimsOf(token: string | undefined): JsonObject | null {
  const part = token?.split('.')[1];
  if (part === undefined) return null;
  try {
    const read: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof read === 'object' && read !== null && !Array.isArray(read) ? (read as JsonObject) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the token was made by this issuer for this program. `{tenantid}` stands for the claim `tid`. `also`: another
 * way in which this one provider writes itself.
 */
export function madeFor(claims: JsonObject, issuer: string, client: string, also?: string): boolean {
  const { iss, aud, tid } = claims;
  const expected = issuer.replace('{tenantid}', typeof tid === 'string' ? tid : '');
  const audiences = Array.isArray(aud) ? aud : [aud];
  return (iss === expected || (also !== undefined && iss === also)) && audiences.includes(client);
}
