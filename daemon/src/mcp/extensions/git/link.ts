import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../../errors.ts';
import { COMMIT, type GitWish, addressOf, isVersion, wishOf } from './address.ts';

/** What somebody pastes: the link of a page on which a plug-in stands, as they copied it. */
export interface LinkSource {
  kind: 'link';
  link: string;
  /** One that they chose themselves. Without it the newest is taken, or the one that the link names. */
  version?: string;
}
/**
 * What a link names. `path`: a version with a folder behind it, and both can hold a slash, so only the repository knows
 * where the one ends. `newest`: the link names the repository alone.
 */
export type LinkWish =
  | { is: 'known'; wish: GitWish }
  | { is: 'path'; url: string; path: string; version?: string }
  | { is: 'newest'; url: string };

const MOST_OF_LINK = 2000;
/** More parts than any folder that somebody would put a plug-in in. */
const MOST_PARTS = 40;
/** What a site puts between the repository and what it shows of it. */
const PAGES = new Set(['tree', 'blob', 'commit', 'releases', 'src']);
/** A folder in which only the description of a plug-in lies: the plug-in is the folder around it. */
const INNER = new Set(['.claude-plugin', '.cursor-plugin']);

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', why, { field });
};

/** Reads a link without asking anybody. */
export function linkOf({ link: given, version }: JsonObject): LinkSource {
  if (typeof given !== 'string' || given.length > MOST_OF_LINK) return wrong('link', 'this is no link');
  const link = given.trim();
  if (version !== undefined && (typeof version !== 'string' || !isVersion(version)))
    return wrong('version', 'this is no name of a version');
  const source: LinkSource = { kind: 'link', link, ...(version === undefined ? {} : { version }) };
  meantBy(source);
  return source;
}

export function meantBy({ link, version }: LinkSource): LinkWish {
  const { origin, parts } = partsOf(link);
  const at = pageIn(origin, parts);
  const url = addressOf(`${origin}/${parts.slice(0, at).join('/')}`);
  const [page, ...rest] = parts.slice(at).filter((p) => p !== '-');
  const known = (wish: JsonObject): LinkWish => ({ is: 'known', wish: wishOf({ url, ...wish }) });
  const chosen = version === undefined ? null : COMMIT.test(version) ? { commit: version } : { version };
  if (page === 'commit') return known(chosen ?? { commit: rest[0] ?? '' });
  if (page === 'releases' && rest[0] === 'tag' && rest.length > 1)
    return known(chosen ?? { version: rest.slice(1).join('/') });
  if (page !== 'tree' && page !== 'blob' && page !== 'src')
    return chosen === null ? { is: 'newest', url } : known(chosen);

  const path = pathOf(page, rest);
  const [first = '', ...folders] = path;
  if (first === '') return chosen === null ? { is: 'newest', url } : known(chosen);
  const subdir = folders.join('/');
  if (COMMIT.test(first)) return known({ ...(chosen ?? { commit: first }), subdir });
  if (folders.length === 0) return known(chosen ?? { version: first });
  const whole = path.join('/');
  if (version === undefined) return { is: 'path', url, path: whole };
  // The version that was chosen says where it ends in the link, when the link names the same one.
  if (whole === version) return known({ version });
  if (whole.startsWith(`${version}/`)) return known({ version, subdir: whole.slice(version.length + 1) });
  return { is: 'path', url, path: whole, version };
}

function partsOf(link: string): { origin: string; parts: string[] } {
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(link) ? link : `https://${link}`);
  if (url === null) return wrong('link', 'this is no link');
  // As a link is copied, a question or a place on the page can stand behind it. They name nothing of the plug-in.
  url.search = '';
  url.hash = '';
  addressOf(url.href);
  try {
    // A slash that was written as %2F is one of the name too.
    const parts = url.pathname.split('/').flatMap((p) => decodeURIComponent(p).split('/'));
    // Written with %2F, a way out of a folder is still there when the address has been read.
    if (!parts.includes('..') && !parts.includes('.'))
      return { origin: url.origin, parts: parts.filter((p) => p !== '') };
  } catch {
    // It holds a sign that is none. What is said of it is the same.
  }
  return wrong('link', 'this is no link');
}

/** Where the repository ends in the path. Of github.com that is known; elsewhere it can lie in groups of groups. */
function pageIn(origin: string, parts: readonly string[]): number {
  if (parts.length < 2) return wrong('link', 'this link leads to a site, and to no plug-in on it');
  if (/^https:\/\/(?:www\.)?github\.com$/.test(origin)) return 2;
  const mark = parts.indexOf('-', 2);
  if (mark > 0) return mark;
  const page = parts.findIndex((p, i) => i >= 2 && PAGES.has(p) && i + 1 < parts.length);
  return page < 0 ? parts.length : page;
}

/** The version and the folder behind it, without the file that a page shows. */
function pathOf(page: string, given: readonly string[]): string[] {
  // Some sites say first what kind of name follows.
  const named = page === 'src' && ['branch', 'tag', 'commit'].includes(given[0] ?? '');
  const refs = given[0] === 'refs' && ['heads', 'tags'].includes(given[1] ?? '');
  let path = given.slice(named ? 1 : refs ? 2 : 0);
  if (page === 'blob' && path.length > 1) path = path.slice(0, -1);
  if (path.length > 1 && INNER.has(path.at(-1) ?? '')) path = path.slice(0, -1);
  if (path.length > MOST_PARTS) return wrong('link', 'this link leads too deep into the repository');
  return path;
}

/** Each way to read a version and a folder behind it out of one path, the shortest version first. */
export function readingsOf(path: string): { version: string; subdir: string }[] {
  const parts = path.split('/');
  return parts
    .map((_, i) => ({ version: parts.slice(0, i + 1).join('/'), subdir: parts.slice(i + 1).join('/') }))
    .filter((r) => isVersion(r.version));
}

const RELEASE = /^v?(\d{1,9}(?:\.\d{1,9}){0,3})$/;
/** The highest of the tags that are called as a finished version is. One without a dot counts only with its v. */
export function newestOf(tags: Iterable<string>): string | null {
  const all = [...tags].flatMap((name) => {
    const [, numbers] = RELEASE.exec(name) ?? [];
    if (numbers === undefined || (!name.startsWith('v') && !numbers.includes('.'))) return [];
    return [{ name, parts: numbers.split('.').map(Number) }];
  });
  const [first] = all.sort((a, b) => {
    for (let i = 0; i < 4; i++) {
      const more = (b.parts[i] ?? 0) - (a.parts[i] ?? 0);
      if (more !== 0) return more;
    }
    return b.name.length - a.name.length || (a.name < b.name ? -1 : 1);
  });
  return first?.name ?? null;
}
