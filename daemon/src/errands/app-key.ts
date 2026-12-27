import { createHmac } from 'node:crypto';
import { canonicalJson } from '@xinu/proto/signing';
import { type Reader, meta } from '../engine/rows.ts';
import { plainAddress } from '../web/address-record.ts';

/** What counts who came from where, and says nothing of the form. */
const TRACKS = new Set(
  'gclid gbraid wbraid dclid fbclid msclkid ttclid twclid li_fat_id igshid yclid mc_cid mc_eid _hsenc _hsmi hsctatracking mkt_tok vero_id oly_enc_id _ga _gl s_cid icid'.split(
    ' ',
  ),
);
const isTracking = (name: string): boolean => TRACKS.has(name.toLowerCase()) || /^utm_/i.test(name);

/** Origin and path, the query in its order of names and without what only counts, and no fragment (rule 2). */
export function canonicalAddress(address: string): string | null {
  const u = plainAddress(address);
  if (u === null || u.username !== '' || u.password !== '') return null;
  const kept = [...u.searchParams].filter(([name]) => !isTracking(name));
  const sorted = kept.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0));
  const query = new URLSearchParams(sorted).toString();
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
  return `${u.origin}${path === '' ? '/' : path}${query === '' ? '' : `?${query}`}`;
}

export const keyOfMac = (r: Reader): string => meta(r, 'digest_key') ?? '';
/** Without the key of this Mac nobody can try an address against it, so it may stay after a purge. */
const under = (key: string, what: string): string =>
  createHmac('sha256', Buffer.from(key, 'base64url')).update(`errand\n${what}`).digest('hex');
export const formDigestOf = (key: string, canonical: string): string => under(key, `form ${canonical}`);
/** Of words that a page or the owner has put into a form: what stays of it after a purge or a withdrawal tells nobody of them. */
export const digestOfWords = (key: string, words: string): string => under(key, `words ${words}`);
/** Until a page of it is read: the form at this address. */
export const appKeyOf = (key: string, o: { space: string; formDigest: string }): string =>
  under(key, canonicalJson([o.space, o.formDigest]));
/** The same request, whatever words somebody finds for it. */
export const requestKeyOf = (key: string, o: { space: string; to: string[]; asks: string[] }): string =>
  under(key, canonicalJson([o.space, o.to, o.asks]));
