import assert from 'node:assert/strict';
import type { ConnectionView } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { GOOGLE_CLIENT, MICROSOFT_CLIENT } from './connections-start.ts';
import { PROFILES, sam, startAuth } from './fake-auth/profiles.ts';
import type { FakeAuth } from './fake-auth/server.ts';
import { FakeGoogleDrive, FakeOneDrive } from './fake-cloud.ts';
import { FakeGoogleSheets } from './fake-sheets.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { ENTRIES, GOOGLE_SECRET, connectPart, signIn } from './mail-daemon.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** The sign-in of Google with the Drive and the sheets of Sam behind it, on the internet of a test. */
export interface SheetsWorld {
  auth: FakeAuth;
  drive: FakeGoogleDrive;
  sheets: FakeGoogleSheets;
}
export function sheetsWorld(web: FixtureWeb): SheetsWorld {
  const auth = startAuth(web, systemClock, PROFILES.google);
  auth.clients.set(GOOGLE_CLIENT, GOOGLE_SECRET);
  const drive = new FakeGoogleDrive(web, auth, sam);
  return { auth, drive, sheets: new FakeGoogleSheets(web, auth, sam, drive) };
}
/** What the owner does on the phone to connect their files and to let bots edit them. Gives the id of the account. */
export const connectSheets = (d: WholeDaemon, { auth }: SheetsWorld): Promise<string> =>
  connectFiles(d, auth, 'google_files');

/** The same on a new Mac: the account is there from the backup, and all that opens it was in the Keychain of the old one. */
export async function connectSheetsAgain(d: WholeDaemon, { auth }: SheetsWorld, part: string): Promise<void> {
  const { accounts } = await d.phone.call('GET', '/accounts');
  const its = (accounts as unknown as ConnectionView[]).find((a) => a.parts?.some((p) => p.id === part));
  assert.equal(its?.words, 'needs_you', 'nobody tells the owner that they have to sign in again');
  for (const [entry, value] of Object.entries(ENTRIES.google))
    await d.phone.change('POST', `/secrets/connector.${its.id}`, { entry, value });
  await signIn(d, auth, sam, its.id);
  await signIn(d, auth, sam, part, { use: 'read_write' });
}

/** The sign-in of Microsoft with the OneDrive of Sam behind it. */
export interface OneDriveWorld {
  auth: FakeAuth;
  one: FakeOneDrive;
}
export function oneDriveWorld(web: FixtureWeb): OneDriveWorld {
  const auth = startAuth(web, systemClock, PROFILES.microsoft);
  auth.clients.set(MICROSOFT_CLIENT, null);
  return { auth, one: new FakeOneDrive(web, auth, sam) };
}
export const connectOneDrive = (d: WholeDaemon, { auth }: OneDriveWorld): Promise<string> =>
  connectFiles(d, auth, 'microsoft_files');

async function connectFiles(
  d: WholeDaemon,
  auth: FakeAuth,
  service: 'google_files' | 'microsoft_files',
): Promise<string> {
  for (const name of ['connections', 'cloud-files', 'documents'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const { part } = await connectPart(d, auth, service, sam, 'personal');
  await signIn(d, auth, sam, part, { use: 'read_write' });
  return part;
}
