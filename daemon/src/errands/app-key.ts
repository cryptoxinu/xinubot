import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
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

export const formDigestOf = (canonical: string): string => sha256Hex(`form ${canonical}`);

/** Until a page of it is read: the form at this address. */
export const appKeyOf = (o: { space: string; formDigest: string }): string =>
  sha256Hex(canonicalJson(['errand', o.space, o.formDigest]));
/** The same request, whatever words somebody finds for it. It names nothing, so it may stay after a purge. */
export const requestKeyOf = (o: { space: string; to: string[]; asks: string[] }): string =>
  sha256Hex(canonicalJson(['errand', o.space, o.to, o.asks]));
