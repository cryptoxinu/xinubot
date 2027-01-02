import { hinted } from '../suites/hint.ts';
import { googleRequest } from '../suites/google.ts';
import { ConnectionError } from '../oauth.ts';
import type { Account, ConnectionDescriptor, Credentials, Identity, OAuthRequest } from '../types.ts';
import { googleDrive } from './google.ts';
import type { Line } from './line.ts';
import { type Drive, objectOf, textOf } from './types.ts';

/**
 * Google Drive without the right to read all of it (rule 52): the owner picks single files in a window of Google, and this
 * program sees those alone. Google opens that window only for a sign-in that asks for this one scope and nothing beside
 * it, so it is a service of its own and no part of the suite.
 */
export const PICKED = 'google_picked';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ABOUT = 'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,permissionId)';

export const pickedDrive: Drive = {
  ...googleDrive,
  id: PICKED,
  reads: 'the files in your Google Drive that you pick for it',
  scope: SCOPE,
  writes: { scopes: [], asks: '' },
};

/** Each sign-in opens the window again. What was picked before stays, so this is also how more files are added. */
function requestOf(a: Account): OAuthRequest {
  const q = {
    ...googleRequest,
    scopes: [SCOPE],
    extra: {
      ...{ access_type: 'offline', prompt: 'consent' },
      ...{ trigger_onepick: 'true', allow_multiple: 'true' },
    },
  };
  return hinted(q, a);
}

/** This sign-in brings no id token, so Drive itself says whose it is. */
async function whoseIs(line: Line): Promise<Identity> {
  const user = objectOf((await line.json(new URL(ABOUT), 'account'))['user']);
  const [principal, email] = [textOf(user['permissionId']), textOf(user['emailAddress'])];
  if (principal === '') throw new ConnectionError('not_supported');
  // Not under the name of the suite: that one knows a person by another number.
  return { service: PICKED, principal, shown: email || textOf(user['displayName']) };
}

/** `lineOf`: to the files of this account. */
export const pickedOnly = (
  lineOf: (a: Account, c: Credentials) => Line,
): Omit<ConnectionDescriptor, 'id' | 'group' | 'accountKind' | 'route' | 'signIn' | 'proof' | 'health'> => ({
  ...{ name: 'Google Drive, single files', aliases: ['google picker'], registration: 'google' },
  can: { reads: [pickedDrive.reads], asks: [] },
  note: 'Xinu Bot finds only the files that you pick in Google’s window. It cannot find or name any other file in your Drive, also when one would fit better. To add files, sign in again and pick them.',
  oauth: requestOf,
  granted: (_a, _c, scopes, use) =>
    Promise.resolve(use === 'read_write' ? 'no' : scopes?.includes(SCOPE) === true ? 'yes' : 'no'),
  identity: (a, c) => whoseIs(lineOf(a, c)),
  // It has no `revoke`: at Google that would end the access of the whole suite too.
  removeBy: 'open myaccount.google.com, then Security, then your connections, and choose Xinu Bot.',
});
