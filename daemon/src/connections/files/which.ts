import { XinuError } from '../../errors.ts';
import type { Reader } from '../../engine/rows.ts';
import { allRows, rootOf, stateOf } from '../rows.ts';
import { type CloudAccount, isFileId } from './types.ts';

/** A file at a service as somebody names it: by its id or by a link to it, with the account when that is known. */
export interface NamedFile {
  account?: string;
  fileId: string;
}
/** An account with files, as a bot may hear of it. */
export interface FilesAccount extends CloudAccount {
  label: string;
  /** The id of its suite. */
  suite: string;
}

/** What a text says of a file. `link`: one that only the service itself can follow. */
export type Named = { id: string; suite?: string } | { link: URL; suite: string };

const GOOGLE = ['docs.google.com', 'drive.google.com', 'sheets.google.com'];
const MICROSOFT = ['onedrive.live.com', '1drv.ms', '1drv.com', 'sharepoint.com', 'live.com'];
const isAt = (host: string, all: readonly string[]): boolean =>
  all.some((h) => host === h || host.endsWith(`.${h}`));

export function namedIn(given: string): Named {
  const text = given.trim();
  if (isFileId(text)) return { id: text };
  const url = URL.parse(text);
  if (url?.protocol === 'https:') {
    const host = url.hostname.toLowerCase();
    if (isAt(host, GOOGLE)) {
      const id = /\/d\/([A-Za-z0-9_-]+)/.exec(url.pathname)?.[1] ?? url.searchParams.get('id') ?? '';
      // `/d/e/` leads to a page that was published, which is none of its files.
      if (id !== 'e' && isFileId(id)) return { id, suite: 'google' };
    }
    if (isAt(host, MICROSOFT)) return { link: url, suite: 'microsoft' };
  }
  throw new XinuError(
    'invalid_argument',
    'fileId is the id of a file at Google Drive or OneDrive, or the link to it',
  );
}

/** The accounts with files in this space that the owner has not paused, those of one suite when a link names it. */
export function filesAccounts(
  r: Reader,
  space: string,
  services: ReadonlyMap<string, string>,
): FilesAccount[] {
  return allRows(r).flatMap((a) => {
    const suite = a.connection === null ? undefined : services.get(stateOf(a).service);
    if (suite === undefined || a.space !== space || a.state === 'removing') return [];
    return [{ id: a.id, space, label: rootOf(r, a).label, suite }];
  });
}

const listed = (all: readonly FilesAccount[]): string => all.map((a) => `${a.id} (${a.label})`).join(', ');

/** The account that a call means, by its id or its name, or all that it can mean. */
export function meant(
  all: readonly FilesAccount[],
  account: string | undefined,
  suite?: string,
): FilesAccount[] {
  const fits = all.filter((a) => suite === undefined || a.suite === suite);
  if (account === undefined) {
    if (fits.length > 0) return fits;
    throw new XinuError(
      'not_found',
      'no account with files at this service is connected in this space. The owner can connect one under Connections',
    );
  }
  const wanted = account.trim().toLowerCase();
  const named = all.filter((a) => a.id.toLowerCase() === wanted || a.label.toLowerCase() === wanted);
  if (named.length > 0) return named;
  const has = all.length === 0 ? 'None is connected in this space' : `There is: ${listed(all)}`;
  throw new XinuError('not_found', `there is no such account with files. ${has}`);
}
export const several = (all: readonly FilesAccount[]): XinuError =>
  new XinuError(
    'invalid_argument',
    `several accounts can open this file. Say which with account: ${listed(all)}`,
  );
