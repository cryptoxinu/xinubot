import list from '../../../../recipes/sites/sites.json' with { type: 'json' };
import { siteKey } from '../../policy/named-sites.ts';

/** What is known of a site beforehand (R-378, R-379). It is changed by a pull request alone. */
export interface SiteEntry {
  /** What the owner calls it. */
  names: string[];
  origin: string;
  /** Where that was read, and on which day. */
  link: string;
  readOn: string;
  /** An official way to the same answer, which goes first. */
  official?: string;
  /** Slower than for any other site. */
  pace?: { gapMs?: number; perDay?: number };
  /** The address of its search, with `{name of an input}` where a value of the plan goes. */
  searchPath?: string;
  /** The owner looks there themselves. */
  byHand?: true;
}
export const SITES: readonly SiteEntry[] = list.sites as SiteEntry[];

const plain = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The one site of this name. Of two that are called the same nobody knows which is meant. */
export function siteNamed(sites: readonly SiteEntry[], name: string): SiteEntry | null {
  const said = plain(name);
  const hits = said === '' ? [] : sites.filter((s) => s.names.some((n) => plain(n) === said));
  const [only] = hits;
  return hits.length === 1 && only !== undefined ? only : null;
}
export const entryOf = (sites: readonly SiteEntry[], origin: string): SiteEntry | null =>
  sites.find((s) => siteKey(s.origin) === siteKey(origin)) ?? null;

/** The search of a site as a link for the owner's own browser, with what of the plan the address has room for. */
export function searchLink(entry: SiteEntry, value: (input: string) => string | null): string {
  if (entry.searchPath === undefined) return `${entry.origin}/`;
  const path = entry.searchPath.replace(/\{([^}]+)\}/g, (_, name: string) =>
    encodeURIComponent(value(name) ?? ''),
  );
  const url = URL.parse(path, entry.origin);
  return url?.origin === entry.origin ? url.href : `${entry.origin}/`;
}
