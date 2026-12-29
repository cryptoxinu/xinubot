import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../../errors.ts';
import { visible } from '../../../policy/odd-characters.ts';
import { hostOf, refusedHost } from '../../../web/egress/addresses.ts';
import { insideOf } from '../manifest.ts';

/** Where a plug-in stands in a repository of git: at one commit, which its whole name pins for good. */
export interface GitAt {
  url: string;
  commit: string;
  /** What the owner or a catalogue called it. It was looked up once, and means nothing since. */
  version?: string;
  /** The folder of the plug-in, when that is not the whole repository. */
  subdir?: string;
}
/** What is asked for: a commit by its whole name, or a version, which is a tag or a branch. */
export type GitWish = Omit<GitAt, 'commit'> & { commit?: string };

export const COMMIT = /^[0-9a-f]{40}$/;
const [MOST_OF_URL, MOST_OF_VERSION, MOST_OF_SUBDIR] = [500, 200, 300];

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', why, { field });
};

/** Reads `{url, commit}` or `{url, version}`, with `subdir` where it is given. Nothing is asked of anybody. */
export function wishOf({ url, commit, version, subdir }: JsonObject): GitWish {
  if ((commit === undefined) === (version === undefined))
    return wrong('version', 'name a version or a commit of the repository, and not both');
  const at = subdir === undefined ? '' : typeof subdir === 'string' ? insideOf(subdir) : null;
  // The owner reads it whole in what they sign.
  if (at === null || at.length > MOST_OF_SUBDIR || visible(at) !== at)
    return wrong('subdir', 'the folder in the repository is no plain path in it');
  const place = { url: addressOf(url), ...(at === '' ? {} : { subdir: at }) };
  if (commit === undefined) return { ...place, version: versionOf(version) };
  return typeof commit === 'string' && COMMIT.test(commit)
    ? { ...place, commit }
    : wrong(
        'commit',
        'a commit is named by all 40 characters of its name: a shorter one can mean another later',
      );
}

/** An address of the web that anybody may read, without a word for the server beside it. */
export function addressOf(given: Json | undefined): string {
  if (typeof given !== 'string' || given.length > MOST_OF_URL || !/^[\x21-\x7e]+$/.test(given))
    return wrong('url', 'the address of the repository is one of the web');
  const url = URL.parse(given);
  if (url?.protocol !== 'https:') return wrong('url', 'the address of the repository begins with https://');
  if (url.username !== '' || url.password !== '')
    return wrong(
      'url',
      'the address holds a name or a password. Xinu Bot signs in nowhere to fetch a plug-in',
    );
  if (url.search !== '' || url.hash !== '' || /[?#]/.test(given))
    return wrong('url', 'the address of the repository has no ? and no #');
  const host = hostOf(url.hostname);
  if (host === null || refusedHost(host) !== null)
    return wrong('url', 'this address is not on the web that everybody can reach');
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '') return wrong('url', 'this is the address of a server, and of no repository on it');
  return `${url.origin}${path}`;
}
/** A name that git could give a tag or a branch, in plain letters. */
export const isVersion = (v: string): boolean =>
  v.length <= MOST_OF_VERSION &&
  /^[A-Za-z0-9_][A-Za-z0-9_.+@/-]*$/.test(v) &&
  !/\.\.|\/\/|\/\.|@\{|\.lock$|[./]$/.test(v);
const versionOf = (v: Json | undefined): string =>
  typeof v === 'string' && isVersion(v) ? v : wrong('version', 'this is no name of a version');
/**
 * Refuses an address in which something looks like a key. Whatever is kept is written without it, so the owner would read
 * another address than the one that is asked, and after a restore nobody could find it.
 */
export function requireNoKey(
  { url, version = '', subdir = '' }: GitWish,
  clean: (text: string) => string,
): void {
  for (const [field, text] of Object.entries({ url, version, subdir })) requireNoKeyIn(field, text, clean);
}
export function requireNoKeyIn(field: string, text: string, clean: (text: string) => string): void {
  if (clean(text) !== text)
    wrong(
      field,
      'something in this looks like a key or a password, and Xinu Bot keeps none in an address. Use one without it',
    );
}
/** What the repository is called: the last part of its address. */
export const nameOfRepository = ({ url, subdir }: Pick<GitAt, 'url' | 'subdir'>): string =>
  (subdir ?? url)
    .split('/')
    .at(-1)
    ?.replace(/\.git$/, '') ?? '';
